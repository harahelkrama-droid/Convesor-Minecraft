import express, { Request, Response, NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import multer from 'multer';
import AdmZip from 'adm-zip';
import fs from 'fs';
import { execSync } from 'child_process';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.resolve(__dirname, 'uploads');
const outputDir = path.resolve(__dirname, 'output');

if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

// Verifica quais ferramentas de compilação existem de verdade neste ambiente
function checkToolAvailable(cmd: string): boolean {
  try {
    execSync(`command -v ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const envCapabilities = {
  java: checkToolAvailable('java'),
  javac: checkToolAvailable('javac'),
  gradle: checkToolAvailable('gradle'),
  cfr: checkToolAvailable('cfr'),
};

const canCompileLocally = envCapabilities.java && envCapabilities.javac && envCapabilities.gradle;

// Limpeza automática de arquivos temporários com mais de 1 hora
const ONE_HOUR_MS = 60 * 60 * 1000;
function cleanupOldFiles(dir: string) {
  try {
    const now = Date.now();
    for (const file of fs.readdirSync(dir)) {
      const fullPath = path.join(dir, file);
      const stat = fs.statSync(fullPath);
      if (stat.isFile() && now - stat.mtimeMs > ONE_HOUR_MS) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch (err) {
    console.warn('Aviso na limpeza de arquivos temporários:', err);
  }
}
setInterval(() => {
  cleanupOldFiles(uploadDir);
  cleanupOldFiles(outputDir);
}, 15 * 60 * 1000);

// Configuração do multer para upload de arquivos .jar ou .zip (limite 100 MB)
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadDir),
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + '-' + file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_'));
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 100 * 1024 * 1024 }, // 100 MB
  fileFilter: (_req, file, cb) => {
    const ext = file.originalname.toLowerCase();
    if (ext.endsWith('.jar') || ext.endsWith('.zip')) {
      cb(null, true);
    } else {
      cb(new Error('Apenas arquivos .jar ou .zip são permitidos.'));
    }
  }
});

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || '',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

function sanitizeModId(name: string): string {
  const cleaned = (name || 'mod_adaptado')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  const base = cleaned || 'mod_adaptado';
  const withPrefix = /^[0-9]/.test(base) ? `mod_${base}` : base;
  return withPrefix.slice(0, 64);
}

function escapeJavaString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ');
}

interface MobConfig {
  id: string;
  name: string;
  type?: 'vanilla' | 'custom';
  enabled: boolean;
  interaction?: 'default' | 'ignore_player' | 'target_baby_villagers' | 'disable_all';
  textureLocation?: string;
}

function buildForgeMainJava(params: {
  modId: string;
  modName: string;
  className: string;
  disablePlayerInteraction: boolean;
  disableModMobsPlayerInteraction: boolean;
  originalModId?: string;
  transferToBabyVillagers: boolean;
  lockBabyStage: boolean;
  lockWeeks: number;
  enableBabyCommand: boolean;
  selectedMobs: MobConfig[];
  preserveOriginal1122Jar?: boolean;
  actionMode?: 'version_only' | 'mob_behavior';
}): string {
  const {
    modId,
    modName,
    className,
    disablePlayerInteraction,
    disableModMobsPlayerInteraction,
    originalModId = '',
    transferToBabyVillagers,
    lockBabyStage,
    lockWeeks,
    enableBabyCommand,
    selectedMobs,
    preserveOriginal1122Jar = false,
    actionMode = 'mob_behavior',
  } = params;

  const isVersionOnly = actionMode === 'version_only';
  const effectiveDisablePlayer = isVersionOnly ? false : Boolean(disablePlayerInteraction);
  const effectiveDisableModMobsPlayer = isVersionOnly ? false : Boolean(disableModMobsPlayerInteraction);
  const effectiveTransferBaby = isVersionOnly ? false : Boolean(transferToBabyVillagers);
  const effectiveLockBaby = isVersionOnly ? false : Boolean(lockBabyStage);
  const effectiveBabyCommand = isVersionOnly ? false : Boolean(enableBabyCommand);

  const safeModName = escapeJavaString(modName);
  const clampedWeeks = Math.min(4, Math.max(2, Number(lockWeeks) || 3));
  // 24000 ticks = 1 dia no Minecraft; 7 dias = 1 semana no jogo
  const lockTicks = -24000 * 7 * clampedWeeks;

  const activeMobs = selectedMobs.filter((m) => m.enabled);
  const customRuleMobs = isVersionOnly
    ? []
    : selectedMobs.filter(
        (m) => m.type === 'custom' && m.enabled && m.interaction && m.interaction !== 'default'
      );
  const toUniqueJavaList = (items: MobConfig[]) =>
    Array.from(
      new Set(
        items
          .map((m) => m.id.trim().toLowerCase())
          .filter(Boolean)
          .map((id) => `"${escapeJavaString(id)}"`)
      )
    ).join(', ');

  const ignorePlayerIds = toUniqueJavaList(
    customRuleMobs.filter((m) => m.interaction === 'ignore_player')
  );
  const targetBabyIds = toUniqueJavaList(
    customRuleMobs.filter((m) => m.interaction === 'target_baby_villagers')
  );
  const disableAllIds = isVersionOnly
    ? ''
    : toUniqueJavaList([
        ...customRuleMobs.filter((m) => m.interaction === 'disable_all'),
        ...selectedMobs.filter((m) => m.type === 'custom' && !m.enabled),
      ]);
  const allCustomModIds = toUniqueJavaList(
    selectedMobs.filter((m) => m.type === 'custom')
  );
  const safeOriginalModId = escapeJavaString((originalModId || '').trim().toLowerCase());

  // No modo Versão de Compatibilidade (para mods não-1.12.2), registramos mobs e ovos de spawn na aba Diversos.
  // No modo Comportamentos dos Mobs, ignoramos conversão/registro de novas entidades e focamos apenas em eventos de IA e /baby.
  const mobsToRegister =
    preserveOriginal1122Jar || actionMode === 'mob_behavior'
      ? []
      : selectedMobs
          .filter((m) => m.type === 'custom' && m.enabled)
          .slice(0, 80);

  const eggPalette: Array<[string, string]> = [
    ['0x2D6A4F', '0xD8F3DC'],
    ['0x9B2226', '0xEE9B00'],
    ['0x3D405B', '0xF2CC8F'],
    ['0x5A189A', '0xE0AAFF'],
    ['0x005F73', '0x94D2BD'],
    ['0x6C584C', '0xDDE5B6'],
    ['0x1D3557', '0xA8DADC'],
    ['0x7F4F24', '0xEDE0D4'],
  ];

  const seenEntityIds = new Set<string>();
  const uniqueMobsToRegister = mobsToRegister.filter((mob, idx) => {
    const entityId = sanitizeModId(mob.id) || `mob_${idx + 1}`;
    if (seenEntityIds.has(entityId)) return false;
    seenEntityIds.add(entityId);
    return true;
  });

  const entityRegistryCalls = uniqueMobsToRegister
    .map((mob, idx) => {
      const entityId = sanitizeModId(mob.id) || `mob_${idx + 1}`;
      const javaMobClass = `CustomMob_${idx + 1}`;
      const [c1, c2] = eggPalette[idx % eggPalette.length];
      return `        EntityRegistry.registerModEntity(new ResourceLocation(MODID, "${entityId}"), ${javaMobClass}.class, "${entityId}", ${idx + 1}, this, 64, 3, true, ${c1}, ${c2});`;
    })
    .join('\n');

  const clientRendererCalls = uniqueMobsToRegister
    .map((_mob, idx) => {
      const javaMobClass = `CustomMob_${idx + 1}`;
      return `            RenderingRegistry.registerEntityRenderingHandler(${javaMobClass}.class, new IRenderFactory<${javaMobClass}>() {
                @Override
                public Render<? super ${javaMobClass}> createRenderFor(RenderManager manager) {
                    return new CustomMobRenderer(manager);
                }
            });`;
    })
    .join('\n');

  const customMobClasses = uniqueMobsToRegister
    .map((mob, idx) => {
      const javaMobClass = `CustomMob_${idx + 1}`;
      const tex = escapeJavaString(mob.textureLocation || 'textures/entity/steve.png');
      const mode = isVersionOnly ? 'default' : (mob.interaction || 'default');
      return `    public static class ${javaMobClass} extends BaseCustomModEntity {
        public ${javaMobClass}(World worldIn) {
            super(worldIn);
        }

        @Override
        protected String getRuleMode() {
            return "${mode}";
        }

        @Override
        public ResourceLocation getCustomTexture() {
            return new ResourceLocation("${tex}");
        }
    }`;
    })
    .join('\n\n');

  const actualModId = preserveOriginal1122Jar ? `${modId}_adaptado`.slice(0, 64) : modId;

  return `package com.portador.${modId};

import com.google.common.base.Predicate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import javax.annotation.Nullable;
import net.minecraft.client.model.ModelBiped;
import net.minecraft.client.renderer.entity.Render;
import net.minecraft.client.renderer.entity.RenderBiped;
import net.minecraft.client.renderer.entity.RenderManager;
import net.minecraft.command.CommandBase;
import net.minecraft.command.CommandException;
import net.minecraft.command.ICommandSender;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityList;
import net.minecraft.entity.EntityLiving;
import net.minecraft.entity.EntityLivingBase;
import net.minecraft.entity.SharedMonsterAttributes;
import net.minecraft.entity.ai.EntityAIAttackMelee;
import net.minecraft.entity.ai.EntityAILookIdle;
import net.minecraft.entity.ai.EntityAINearestAttackableTarget;
import net.minecraft.entity.ai.EntityAISwimming;
import net.minecraft.entity.ai.EntityAITasks;
import net.minecraft.entity.ai.EntityAIWanderAvoidWater;
import net.minecraft.entity.ai.EntityAIWatchClosest;
import net.minecraft.entity.monster.EntityMob;
import net.minecraft.entity.passive.EntityVillager;
import net.minecraft.entity.player.EntityPlayer;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.ResourceLocation;
import net.minecraft.util.text.TextComponentString;
import net.minecraft.world.World;
import net.minecraftforge.common.MinecraftForge;
import net.minecraftforge.event.entity.EntityJoinWorldEvent;
import net.minecraftforge.event.entity.living.LivingEvent.LivingUpdateEvent;
import net.minecraftforge.event.entity.living.LivingSetAttackTargetEvent;
import net.minecraftforge.event.entity.player.PlayerInteractEvent;
import net.minecraftforge.fml.client.registry.IRenderFactory;
import net.minecraftforge.fml.client.registry.RenderingRegistry;
import net.minecraftforge.fml.common.Mod;
import net.minecraftforge.fml.common.Mod.EventHandler;
import net.minecraftforge.fml.common.event.FMLInitializationEvent;
import net.minecraftforge.fml.common.event.FMLPreInitializationEvent;
import net.minecraftforge.fml.common.event.FMLServerStartingEvent;
import net.minecraftforge.fml.common.eventhandler.SubscribeEvent;
import net.minecraftforge.fml.common.registry.EntityRegistry;
import net.minecraftforge.fml.relauncher.Side;
import net.minecraftforge.fml.relauncher.SideOnly;

/**
 * Mod adaptado para Minecraft 1.12.2 Forge (Java 8).
 * Mobs configurados: ${escapeJavaString(activeMobs.map((m) => m.name).join(', ') || 'Nenhum especificado')}
 */
@Mod(modid = "${actualModId}", name = "${safeModName}", version = "1.0.0", acceptedMinecraftVersions = "[1.12.2]")
public class ${className} {
    public static final String MODID = "${actualModId}";
    public static final String ORIGINAL_MODID = "${safeOriginalModId}";
    public static final boolean DISABLE_MOD_MOBS_PLAYER_INTERACTION = ${effectiveDisableModMobsPlayer ? 'true' : 'false'};
    public static final int LOCK_WEEKS = ${clampedWeeks};
    public static final int BABY_LOCK_AGE_TICKS = ${lockTicks};

    // Regras específicas para mobs personalizados do mod (por nome de classe ou ID de registro)
    public static final List<String> ALL_MOD_MOBS = Arrays.<String>asList(${allCustomModIds});
    public static final List<String> MOBS_IGNORAR_JOGADOR = Arrays.<String>asList(${ignorePlayerIds});
    public static final List<String> MOBS_FOCAR_BEBES = Arrays.<String>asList(${targetBabyIds});
    public static final List<String> MOBS_DESATIVAR_INTERACAO = Arrays.<String>asList(${disableAllIds});

    @EventHandler
    public void preInit(FMLPreInitializationEvent event) {
        ${isVersionOnly ? '// Modo Apenas Versao de Compatibilidade: comportamento dos mobs preservado' : 'MinecraftForge.EVENT_BUS.register(new VillagerModHandler());'}
${entityRegistryCalls ? `${entityRegistryCalls}\n` : '        // Entidades originais do mod 1.12.2 preservadas no pacote\n'}        if (event.getSide().isClient()) {
            ClientProxyHooks.registerRenderers();
        }
    }

    @EventHandler
    public void init(FMLInitializationEvent event) {
        // Inicialização concluída
    }

    @EventHandler
    public void serverStarting(FMLServerStartingEvent event) {
        ${effectiveBabyCommand ? 'event.registerServerCommand(new CommandBaby());' : '// Modo Apenas Versao de Compatibilidade: comando /baby ignorado'}
    }

    @SideOnly(Side.CLIENT)
    public static class ClientProxyHooks {
        public static void registerRenderers() {
${clientRendererCalls || '            // Renderizadores registrados pelo mod original'}
        }
    }

    @SideOnly(Side.CLIENT)
    public static class CustomMobRenderer extends RenderBiped<BaseCustomModEntity> {
        private static final ResourceLocation FALLBACK_TEXTURE = new ResourceLocation("textures/entity/steve.png");

        public CustomMobRenderer(RenderManager manager) {
            super(manager, new ModelBiped(), 0.5F);
        }

        @Override
        protected ResourceLocation getEntityTexture(BaseCustomModEntity entity) {
            ResourceLocation tex = entity.getCustomTexture();
            return tex != null ? tex : FALLBACK_TEXTURE;
        }
    }

    public static abstract class BaseCustomModEntity extends EntityMob {
        public BaseCustomModEntity(World worldIn) {
            super(worldIn);
            this.setSize(0.6F, 1.95F);
        }

        protected abstract String getRuleMode();

        public abstract ResourceLocation getCustomTexture();

        @Override
        protected void applyEntityAttributes() {
            super.applyEntityAttributes();
            this.getEntityAttribute(SharedMonsterAttributes.MAX_HEALTH).setBaseValue(24.0D);
            this.getEntityAttribute(SharedMonsterAttributes.MOVEMENT_SPEED).setBaseValue(0.28D);
            this.getEntityAttribute(SharedMonsterAttributes.ATTACK_DAMAGE).setBaseValue(4.0D);
            this.getEntityAttribute(SharedMonsterAttributes.FOLLOW_RANGE).setBaseValue(24.0D);
        }

        @Override
        protected void initEntityAI() {
            this.tasks.addTask(0, new EntityAISwimming(this));
            this.tasks.addTask(2, new EntityAIAttackMelee(this, 1.1D, false));
            this.tasks.addTask(5, new EntityAIWanderAvoidWater(this, 0.8D));
            this.tasks.addTask(6, new EntityAIWatchClosest(this, EntityPlayer.class, 8.0F));
            this.tasks.addTask(6, new EntityAILookIdle(this));

            String mode = getRuleMode();
            if ("disable_all".equals(mode)) {
                return;
            }

            if ("target_baby_villagers".equals(mode) || ${effectiveTransferBaby ? 'true' : 'false'}) {
                this.targetTasks.addTask(2, new EntityAINearestAttackableTarget<EntityVillager>(
                    this,
                    EntityVillager.class,
                    10,
                    true,
                    false,
                    new Predicate<EntityVillager>() {
                        @Override
                        public boolean apply(@Nullable EntityVillager v) {
                            return v != null && v.isChild();
                        }
                    }
                ));
            }

            if (!"ignore_player".equals(mode) && !"target_baby_villagers".equals(mode) && !DISABLE_MOD_MOBS_PLAYER_INTERACTION && !${effectiveDisablePlayer ? 'true' : 'false'}) {
                this.targetTasks.addTask(3, new EntityAINearestAttackableTarget<EntityPlayer>(this, EntityPlayer.class, true));
            }
        }
    }

${customMobClasses}
${isVersionOnly ? '}' : `
    /**
     * Comando executado no CHAT DO JOGO (tecla T -> /baby).
     * Transforma todos os aldeões adultos carregados no mundo em bebês.
     */
    public static class CommandBaby extends CommandBase {
        @Override
        public String getName() {
            return "baby";
        }

        @Override
        public String getUsage(ICommandSender sender) {
            return "/baby - Transforma todos os aldeões adultos em bebês";
        }

        @Override
        public int getRequiredPermissionLevel() {
            return 0;
        }

        @Override
        public void execute(MinecraftServer server, ICommandSender sender, String[] args) throws CommandException {
            World world = sender.getEntityWorld();
            if (world == null || world.isRemote) {
                return;
            }

            int count = 0;
            for (Entity entity : new ArrayList<Entity>(world.loadedEntityList)) {
                if (entity instanceof EntityVillager) {
                    EntityVillager villager = (EntityVillager) entity;
                    if (!villager.isChild()) {
                        villager.setGrowingAge(BABY_LOCK_AGE_TICKS);
                        count++;
                    } else if (${effectiveLockBaby ? 'true' : 'false'}) {
                        villager.setGrowingAge(BABY_LOCK_AGE_TICKS);
                    }
                }
            }

            sender.sendMessage(new TextComponentString(
                "\\u00a7a[${safeModName}] " + count + " aldeao(oes) adulto(s) transformado(s) em bebe(s)"
                + (${effectiveLockBaby ? 'true' : 'false'} ? " (fase travada por " + LOCK_WEEKS + " semanas)." : ".")
            ));
        }
    }

    /**
     * Manipuladores de eventos Forge 1.12.2 para aldeões bebês e mobs personalizados.
     */
    public static class VillagerModHandler {

        private boolean matchesList(EntityLiving living, List<String> rules) {
            if (rules == null || rules.isEmpty()) {
                return false;
            }
            String simpleName = living.getClass().getSimpleName().toLowerCase();
            ResourceLocation regKey = EntityList.getKey(living);
            String regPath = regKey != null ? regKey.getResourcePath().toLowerCase() : "";
            String regFull = regKey != null ? regKey.toString().toLowerCase() : "";

            for (String rule : rules) {
                if (rule == null || rule.trim().isEmpty()) {
                    continue;
                }
                String r = rule.trim().toLowerCase();
                if (simpleName.contains(r) || regPath.contains(r) || regFull.contains(r)) {
                    return true;
                }
            }
            return false;
        }

        private boolean isModExclusiveMob(EntityLiving living) {
            if (living instanceof BaseCustomModEntity) {
                return true;
            }
            ResourceLocation regKey = EntityList.getKey(living);
            if (regKey != null) {
                String domain = regKey.getResourceDomain().toLowerCase();
                if (domain.equals(MODID.toLowerCase()) || (!ORIGINAL_MODID.isEmpty() && domain.equals(ORIGINAL_MODID))) {
                    return true;
                }
                if (!"minecraft".equals(domain)) {
                    return true;
                }
            }
            return matchesList(living, ALL_MOD_MOBS);
        }

        private void redirectToBabyVillager(EntityLiving living) {
            List<EntityVillager> babies = living.world.getEntitiesWithinAABB(
                EntityVillager.class,
                living.getEntityBoundingBox().grow(16.0D),
                new Predicate<EntityVillager>() {
                    @Override
                    public boolean apply(@Nullable EntityVillager v) {
                        return v != null && v.isChild();
                    }
                }
            );
            if (!babies.isEmpty()) {
                living.setAttackTarget(babies.get(0));
            }
        }

        @SubscribeEvent
        public void onEntityUpdate(LivingUpdateEvent event) {
            if (${effectiveLockBaby ? 'true' : 'false'} && event.getEntityLiving() instanceof EntityVillager) {
                EntityVillager villager = (EntityVillager) event.getEntityLiving();
                if (villager.isChild() && villager.getGrowingAge() > BABY_LOCK_AGE_TICKS + 24000) {
                    villager.setGrowingAge(BABY_LOCK_AGE_TICKS);
                }
            }
        }

        @SubscribeEvent
        public void onPlayerEntityInteract(PlayerInteractEvent.EntityInteract event) {
            if (!(event.getTarget() instanceof EntityLiving) || event.getTarget() instanceof EntityVillager) {
                return;
            }
            EntityLiving living = (EntityLiving) event.getTarget();
            boolean modExclusiveDisabled = DISABLE_MOD_MOBS_PLAYER_INTERACTION && isModExclusiveMob(living);
            if (modExclusiveDisabled || matchesList(living, MOBS_DESATIVAR_INTERACAO) || matchesList(living, MOBS_IGNORAR_JOGADOR)) {
                event.setCanceled(true);
            }
        }

        @SubscribeEvent
        public void onSetAttackTarget(LivingSetAttackTargetEvent event) {
            EntityLivingBase target = event.getTarget();
            EntityLivingBase entity = event.getEntityLiving();
            if (!(entity instanceof EntityLiving) || target == null) {
                return;
            }

            EntityLiving living = (EntityLiving) entity;

            if (matchesList(living, MOBS_DESATIVAR_INTERACAO)) {
                living.setAttackTarget(null);
                return;
            }

            if (matchesList(living, MOBS_FOCAR_BEBES) && target instanceof EntityPlayer) {
                living.setAttackTarget(null);
                redirectToBabyVillager(living);
                return;
            }

            if (matchesList(living, MOBS_IGNORAR_JOGADOR) && target instanceof EntityPlayer) {
                living.setAttackTarget(null);
                if (${effectiveTransferBaby ? 'true' : 'false'}) {
                    redirectToBabyVillager(living);
                }
                return;
            }

            boolean blockPlayer = ${effectiveDisablePlayer ? 'true' : 'false'} || (DISABLE_MOD_MOBS_PLAYER_INTERACTION && isModExclusiveMob(living));
            if (blockPlayer && target instanceof EntityPlayer) {
                living.setAttackTarget(null);
                if (${effectiveTransferBaby ? 'true' : 'false'}) {
                    redirectToBabyVillager(living);
                }
            }
        }

        @SubscribeEvent
        public void onEntityJoinWorld(EntityJoinWorldEvent event) {
            if (!(event.getEntity() instanceof EntityLiving) || event.getEntity() instanceof EntityVillager) {
                return;
            }

            EntityLiving living = (EntityLiving) event.getEntity();
            boolean customDisableAll = matchesList(living, MOBS_DESATIVAR_INTERACAO);
            boolean customIgnorePlayer = matchesList(living, MOBS_IGNORAR_JOGADOR);
            boolean customTargetBaby = matchesList(living, MOBS_FOCAR_BEBES);
            boolean modExclusiveDisabled = DISABLE_MOD_MOBS_PLAYER_INTERACTION && isModExclusiveMob(living);

            if (customDisableAll || customIgnorePlayer || customTargetBaby || modExclusiveDisabled || ${effectiveDisablePlayer ? 'true' : 'false'}) {
                List<EntityAITasks.EntityAITaskEntry> toRemove = new ArrayList<EntityAITasks.EntityAITaskEntry>();
                for (EntityAITasks.EntityAITaskEntry entry : living.targetTasks.taskEntries) {
                    if (entry.action instanceof EntityAINearestAttackableTarget) {
                        toRemove.add(entry);
                    }
                }
                for (EntityAITasks.EntityAITaskEntry entry : toRemove) {
                    living.targetTasks.removeTask(entry.action);
                }
            }

            if (customDisableAll) {
                return;
            }

            if ((customTargetBaby || ((customIgnorePlayer || modExclusiveDisabled || ${effectiveDisablePlayer ? 'true' : 'false'}) && ${effectiveTransferBaby ? 'true' : 'false'})) && living instanceof net.minecraft.entity.EntityCreature) {
                living.targetTasks.addTask(
                    2,
                    new EntityAINearestAttackableTarget<EntityVillager>(
                        (net.minecraft.entity.EntityCreature) living,
                        EntityVillager.class,
                        10,
                        true,
                        false,
                        new Predicate<EntityVillager>() {
                            @Override
                            public boolean apply(@Nullable EntityVillager v) {
                                return v != null && v.isChild();
                            }
                        }
                    )
                );
            }
        }
    }
}`}
`;
}

function buildGradleScript(modId: string, modName: string, preserveOriginal1122Jar = false): string {
  const originalJarBlock = preserveOriginal1122Jar
    ? `
dependencies {
    compile files('libs/mod-original.jar')
}

jar {
    duplicatesStrategy = 'exclude'
    from(zipTree('libs/mod-original.jar')) {
        exclude 'META-INF/*.SF', 'META-INF/*.DSA', 'META-INF/*.RSA', 'mcmod.info'
    }
}
`
    : '';
  return `buildscript {
    repositories {
        mavenCentral()
        maven {
            name = "forge"
            url = "https://maven.minecraftforge.net/"
        }
    }
    dependencies {
        classpath 'com.anatawa12.forge:ForgeGradle:2.3-1.0.8'
    }
}
apply plugin: 'net.minecraftforge.gradle.forge'

version = "1.0.0"
group = "com.portador.${modId}"
archivesBaseName = "${modId}-1.12.2-forge"

sourceCompatibility = targetCompatibility = '1.8'
compileJava {
    sourceCompatibility = targetCompatibility = '1.8'
}

minecraft {
    version = "1.12.2-14.23.5.2847"
    runDir = "run"
    mappings = "snapshot_20171003"
    makeObfSourceJar = false
}
${originalJarBlock}
processResources {
    inputs.property "version", project.version
    inputs.property "mcversion", project.minecraft.version
    from(sourceSets.main.resources.srcDirs) {
        include 'mcmod.info'
        expand 'version': project.version, 'mcversion': project.minecraft.version
    }
    from(sourceSets.main.resources.srcDirs) {
        exclude 'mcmod.info'
    }
}
// Nome do mod: ${escapeJavaString(modName)}
`;
}

function buildGithubWorkflowYml(modId: string): string {
  return `name: Compilar Mod Forge 1.12.2 (.jar)

on:
  push:
    branches: [ main, master ]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build:
    runs-on: ubuntu-latest

    steps:
      - name: Baixar código do repositório
        uses: actions/checkout@v4

      - name: Extrair .zip do projeto se enviado compactado
        run: |
          if [ ! -f "build.gradle" ]; then
            if ls *.part* >/dev/null 2>&1; then
              echo "Juntando partes do projeto (.part*)..."
              cat $(ls *.part* | sort -V) > projeto_completo.zip
              unzip -o projeto_completo.zip
              rm -f projeto_completo.zip
            else
              ZIP_FILE=$(ls *.zip 2>/dev/null | head -n 1)
              if [ -n "$ZIP_FILE" ]; then
                echo "Extraindo $ZIP_FILE..."
                unzip -o "$ZIP_FILE"
              fi
            fi
          fi

      - name: Instalar Java 8 (Temurin)
        uses: actions/setup-java@v4
        with:
          distribution: 'temurin'
          java-version: '8'

      - name: Baixar Gradle 4.10.3
        run: |
          curl -sSL -o /tmp/gradle-4.10.3-bin.zip https://services.gradle.org/distributions/gradle-4.10.3-bin.zip
          unzip -q /tmp/gradle-4.10.3-bin.zip -d /tmp/

      - name: Compilar mod (.jar) com ForgeGradle
        run: |
          /tmp/gradle-4.10.3/bin/gradle setupCiWorkspace build --no-daemon

      - name: Publicar .jar direto em Releases (sem .zip)
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          JAR_FILE=$(ls build/libs/*.jar | grep -v -- '-sources\\.jar$' | head -n 1)
          if [ -n "$JAR_FILE" ]; then
            TAG="build-\${{ github.run_number }}"
            gh release create "$TAG" "$JAR_FILE" --title "Build #\${{ github.run_number }} (.jar pronto)" --notes "Arquivo .jar compilado automaticamente para Minecraft 1.12.2 Forge." --latest || true
          fi

      - name: Disponibilizar .jar também em Artifacts
        uses: actions/upload-artifact@v4
        with:
          name: ${modId}-1.12.2-forge-jar
          path: |
            build/libs/*.jar
            !build/libs/*-sources.jar
`;
}

function buildWindowsBat(modId: string): string {
  return `@echo off
chcp 65001 >nul
echo ============================================
echo   Compilador 1-Clique - Forge 1.12.2 (.jar)
echo   Mod: ${modId}
echo ============================================
echo.

where java >nul 2>nul
if errorlevel 1 (
    echo [ERRO] Java 8 (JDK 8) nao encontrado neste PC.
    echo Instale o Temurin JDK 8 (https://adoptium.net) e rode este arquivo novamente.
    pause
    exit /b 1
)

if not exist ".gradle-local\\gradle-4.10.3\\bin\\gradle.bat" (
    echo Baixando Gradle 4.10.3 portatil...
    if not exist ".gradle-local" mkdir ".gradle-local"
    powershell -Command "Invoke-WebRequest -Uri 'https://services.gradle.org/distributions/gradle-4.10.3-bin.zip' -OutFile '.gradle-local\\gradle.zip'"
    powershell -Command "Expand-Archive -Path '.gradle-local\\gradle.zip' -DestinationPath '.gradle-local' -Force"
)

echo Compilando projeto Forge 1.12.2...
call ".gradle-local\\gradle-4.10.3\\bin\\gradle.bat" setupCiWorkspace build --no-daemon

if exist "build\\libs" (
    echo.
    echo [OK] Pronto! O arquivo .jar esta em: build\\libs\\
    explorer "build\\libs"
) else (
    echo.
    echo [ERRO] Falha na compilacao. Verifique se o Java ativo e o JDK 8.
)
pause
`;
}

function buildLinuxSh(modId: string): string {
  return `#!/usr/bin/env bash
set -e
echo "============================================"
echo "  Compilador 1-Clique - Forge 1.12.2 (.jar)"
echo "  Mod: ${modId}"
echo "============================================"

if ! command -v java >/dev/null 2>&1; then
  echo "[ERRO] Java 8 (JDK 8) nao encontrado."
  echo "Instale o OpenJDK 8 / Temurin 8 e tente novamente."
  exit 1
fi

if [ ! -f ".gradle-local/gradle-4.10.3/bin/gradle" ]; then
  echo "Baixando Gradle 4.10.3 portatil..."
  mkdir -p .gradle-local
  curl -sSL -o .gradle-local/gradle.zip https://services.gradle.org/distributions/gradle-4.10.3-bin.zip
  unzip -q -o .gradle-local/gradle.zip -d .gradle-local
fi

chmod +x .gradle-local/gradle-4.10.3/bin/gradle
echo "Compilando projeto Forge 1.12.2..."
.gradle-local/gradle-4.10.3/bin/gradle setupCiWorkspace build --no-daemon

echo ""
echo "[OK] Arquivos .jar gerados em build/libs/:"
ls -lh build/libs/*.jar
`;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  // Endpoint de status real das ferramentas do ambiente
  app.get('/api/status', (_req, res) => {
    res.json({
      capabilities: envCapabilities,
      canCompileLocally,
      mode: canCompileLocally ? 'compile' : 'source_only',
      message: canCompileLocally
        ? 'Java 8, Gradle e ferramentas disponíveis para compilação.'
        : 'Ambiente web sem Java 8 / Gradle / Forge MDK. O servidor gera o projeto-fonte completo para Minecraft 1.12.2 Forge (.zip) pronto para compilar com ./gradlew build.'
    });
  });

  // Função reutilizável de leitura/análise segura do arquivo .jar/.zip (sem executá-lo)
  const analyzeModFile = (filePath: string, originalName: string, fileSize: number) => {
    let modName = originalName.replace(/\.(jar|zip)$/i, '').replace(/[-_]/g, ' ');
    let originalModId = '';
    let modVersion = '1.0.0';
    let modAuthor = 'Não informado';
    let sourceMinecraftVersion = 'Desconhecida';
    let loader = 'Não identificado';
    const dependencies: string[] = [];
    const detectedContents = {
      blocks: 0,
      items: 0,
      entities: 0,
      biomes: 0,
      recipes: 0,
      guis: 0,
    };

    const detectedMobs: MobConfig[] = [
      { id: 'villager', name: 'Aldeão (Villager - Adulto)', type: 'vanilla', enabled: true, interaction: 'default' },
      { id: 'villager_baby', name: 'Aldeão Bebê / Criança (Child Villager)', type: 'vanilla', enabled: true, interaction: 'target_baby_villagers' },
      { id: 'player', name: 'Jogador (Player)', type: 'vanilla', enabled: false, interaction: 'ignore_player' },
    ];
    let totalEntries = 0;
    let isModpack = false;
    let modpackModCount = 0;
    const modpackMods: string[] = [];
    let nestedJarCount = 0;

    const ignoredClassWords = [
      'render', 'renderer', 'model', 'client', 'layer', 'factory', 'animation',
      'sound', 'event', 'registry', 'init', 'spawner', 'goal',
      'helper', 'util', 'handler', 'manager', 'config', 'packet', 'network',
      'screen', 'gui', 'container', 'menu', 'blockentity', 'tileentity',
      'projectile', 'arrow', 'bullet', 'part', 'hitbox'
    ];

    const addCustomMob = (raw: string, displayNameOverride?: string, textureLocation?: string) => {
      const cleaned = raw
        .replace(/\.(class|java|geo\.json|animation\.json|json|png)$/i, '')
        .replace(/_spawn_egg$/i, '')
        .trim();
      const lowerClean = cleaned.toLowerCase();
      if (!cleaned || cleaned.length < 3 || cleaned.includes('$')) return;
      if (/^entityai/i.test(lowerClean) || /_ai$/i.test(lowerClean)) return;
      if (ignoredClassWords.some((w) => lowerClean.endsWith(w) || lowerClean.includes(`_${w}`))) return;
      const normalizedId = lowerClean
        .replace(/^entity(?=[a-z0-9_]{3,})/, '')
        .replace(/entity$/i, '')
        .replace(/[^a-z0-9_]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
      if (!normalizedId || normalizedId.length < 3) return;
      const existing = detectedMobs.find((m) => m.id === normalizedId);
      if (existing) {
        if (textureLocation && !existing.textureLocation) {
          existing.textureLocation = textureLocation;
        }
        if (displayNameOverride && existing.name.toLowerCase() === normalizedId.replace(/_/g, ' ')) {
          existing.name = displayNameOverride;
        }
        return;
      }
      const prettyName = displayNameOverride || (
        cleaned
          .replace(/^entity/i, '')
          .replace(/entity$/i, '')
          .replace(/[_-]+/g, ' ')
          .replace(/([a-z])([A-Z])/g, '$1 $2')
          .trim() || cleaned
      );
      detectedMobs.push({
        id: normalizedId,
        name: prettyName.charAt(0).toUpperCase() + prettyName.slice(1),
        type: 'custom',
        enabled: true,
        interaction: 'ignore_player',
        ...(textureLocation ? { textureLocation } : {}),
      });
      detectedContents.entities++;
    };

    const zip = new AdmZip(filePath);
    const zipEntries = zip.getEntries();
    totalEntries = zipEntries.length;

    for (const entry of zipEntries) {
      const entryName = entry.entryName;
      const lower = entryName.toLowerCase();

      if (lower.includes('/blockstates/') || lower.includes('/models/block/')) detectedContents.blocks++;
      if (lower.includes('/models/item/')) detectedContents.items++;
      if (lower.includes('/recipes/') && lower.endsWith('.json')) detectedContents.recipes++;
      if (lower.includes('/worldgen/biome/') || lower.includes('/biomes/')) detectedContents.biomes++;
      if (lower.includes('/gui/') || lower.includes('/screen/') || lower.includes('/container/')) detectedContents.guis++;

      const parts = entryName.split('/');
      const fileName = parts[parts.length - 1] || '';

      // Extrai caminho de textura ResourceLocation se estiver em assets/<ns>/textures/...
      const texMatch = entryName.match(/^assets\/([^/]+)\/textures\/(.+\.png)$/i);
      const texResource = texMatch ? `${texMatch[1]}:textures/${texMatch[2]}` : undefined;

      if (
        (lower.includes('/entity/') || lower.includes('/entities/') || lower.includes('/mobs/') || lower.includes('/creatures/')) &&
        (lower.endsWith('.class') || lower.endsWith('.java'))
      ) {
        addCustomMob(fileName);
      } else if (lower.includes('/models/item/') && lower.endsWith('_spawn_egg.json')) {
        addCustomMob(fileName);
      } else if (
        (lower.includes('/geo/') && lower.endsWith('.geo.json')) ||
        ((lower.includes('/textures/entity/') || lower.includes('/textures/entities/') || lower.includes('/textures/mob/') || lower.includes('/textures/mobs/')) &&
          lower.endsWith('.png') && !lower.includes('glow') && !lower.includes('eyes') && !lower.includes('overlay')) ||
        ((lower.includes('/entity_types/') || lower.includes('/entities/')) && lower.endsWith('.json'))
      ) {
        addCustomMob(fileName, undefined, texResource);
      } else if (lower.includes('/lang/') && (lower.endsWith('.json') || lower.endsWith('.lang'))) {
        try {
          const langRaw = entry.getData().toString('utf8');
          if (lower.endsWith('.json')) {
            const obj = JSON.parse(langRaw);
            for (const [k, v] of Object.entries(obj || {})) {
              if (typeof v !== 'string') continue;
              const eggMatch = k.match(/^item\.[^.]+\.([a-z0-9_]+)_spawn_egg$/i);
              const entMatch = k.match(/^entity\.[^.]+\.([a-z0-9_]+)$/i);
              if (eggMatch) {
                addCustomMob(eggMatch[1], v.replace(/\s*spawn\s*egg$/i, '').replace(/^invocar\s+/i, '').trim());
              } else if (entMatch) {
                addCustomMob(entMatch[1], v.trim());
              }
            }
          } else {
            for (const line of langRaw.split(/\r?\n/)) {
              const m = line.match(/^entity\.(?:[^.]+\.)?([a-z0-9_]+)\.name=(.+)$/i);
              if (m) {
                addCustomMob(m[1], m[2].trim());
              }
            }
          }
        } catch {
          // Ignora arquivo de idioma inválido
        }
      }

      if (lower.endsWith('mcmod.info')) {
        try {
          const content = entry.getData().toString('utf8');
          const info = JSON.parse(content);
          const modData = Array.isArray(info) ? info[0] : (info.modList ? info.modList[0] : info);
          if (modData) {
            if (modData.modid) originalModId = String(modData.modid).trim().toLowerCase();
            modName = modData.name || modName;
            modVersion = modData.version || modVersion;
            modAuthor = Array.isArray(modData.authorList)
              ? modData.authorList.join(', ')
              : (modData.author || modAuthor);
            sourceMinecraftVersion = modData.mcversion || '1.12.2';
            loader = 'Forge';
            if (Array.isArray(modData.dependencies)) {
              for (const d of modData.dependencies) {
                if (typeof d === 'string' && !dependencies.includes(d)) dependencies.push(d);
              }
            }
          }
        } catch {
          // Ignora mcmod.info inválido
        }
      } else if (lower.endsWith('fabric.mod.json')) {
        try {
          const content = entry.getData().toString('utf8');
          const info = JSON.parse(content);
          if (info.id) originalModId = String(info.id).trim().toLowerCase();
          modName = info.name || modName;
          modVersion = info.version || modVersion;
          modAuthor = info.authors
            ? (Array.isArray(info.authors)
                ? info.authors.map((a: any) => (typeof a === 'string' ? a : a?.name)).filter(Boolean).join(', ')
                : String(info.authors))
            : modAuthor;
          sourceMinecraftVersion = info.depends?.minecraft || sourceMinecraftVersion;
          loader = 'Fabric';
          if (info.depends && typeof info.depends === 'object') {
            for (const key of Object.keys(info.depends)) {
              if (!dependencies.includes(key)) dependencies.push(key);
            }
          }
        } catch {
          // Ignora fabric.mod.json inválido
        }
      } else if (lower.endsWith('meta-inf/mods.toml') || lower.endsWith('meta-inf/neoforge.mods.toml')) {
        try {
          const content = entry.getData().toString('utf8');
          loader = lower.includes('neoforge') ? 'NeoForge' : 'Forge (moderno)';
          const modIdMatch = content.match(/modId\s*=\s*"([^"]+)"/);
          const displayName = content.match(/displayName\s*=\s*"([^"]+)"/);
          const versionMatch = content.match(/version\s*=\s*"([^"]+)"/);
          const authorsMatch = content.match(/authors\s*=\s*"([^"]+)"/);
          if (modIdMatch) originalModId = modIdMatch[1].trim().toLowerCase();
          if (displayName) modName = displayName[1];
          if (versionMatch && versionMatch[1] !== '${file.jarVersion}') modVersion = versionMatch[1];
          if (authorsMatch) modAuthor = authorsMatch[1];
          if (sourceMinecraftVersion === 'Desconhecida') {
            sourceMinecraftVersion = lower.includes('neoforge') ? '1.20.4+' : '1.14+';
          }
        } catch {
          // Ignora mods.toml inválido
        }
      } else if (lower === 'manifest.json') {
        try {
          const manifest = JSON.parse(entry.getData().toString('utf8'));
          if (manifest?.manifestType === 'minecraftModpack') {
            isModpack = true;
            if (manifest.name) modName = String(manifest.name);
            if (manifest.version) modVersion = String(manifest.version);
            if (manifest.author) modAuthor = String(manifest.author);
            if (manifest.minecraft?.version) sourceMinecraftVersion = String(manifest.minecraft.version);
            const primaryLoader = Array.isArray(manifest.minecraft?.modLoaders)
              ? manifest.minecraft.modLoaders.find((l: any) => l?.primary)?.id || manifest.minecraft.modLoaders[0]?.id
              : '';
            loader = primaryLoader ? `Modpack (${primaryLoader})` : 'Modpack CurseForge';
            if (Array.isArray(manifest.files)) {
              modpackModCount = Math.max(modpackModCount, manifest.files.length);
            }
          }
        } catch {
          // Ignora manifest.json inválido
        }
      } else if (lower === 'modlist.html') {
        try {
          const html = entry.getData().toString('utf8');
          const matches = [...html.matchAll(/<a[^>]*>([^<]+)<\/a>/g)].map((m) => m[1].trim()).filter(Boolean);
          if (matches.length > 0) {
            modpackModCount = Math.max(modpackModCount, matches.length);
            for (const item of matches) {
              if (modpackMods.length < 30 && !modpackMods.includes(item)) {
                modpackMods.push(item);
              }
            }
          }
        } catch {
          // Ignora modlist.html inválido
        }
      } else if (lower.endsWith('.jar') && nestedJarCount < 40) {
        nestedJarCount++;
        try {
          const innerZip = new AdmZip(entry.getData());
          for (const innerEntry of innerZip.getEntries()) {
            const innerLower = innerEntry.entryName.toLowerCase();
            const innerParts = innerEntry.entryName.split('/');
            const innerFile = innerParts[innerParts.length - 1] || '';
            if (
              (innerLower.includes('/entity/') || innerLower.includes('/entities/') || innerLower.includes('/mobs/') || innerLower.includes('/creatures/')) &&
              (innerLower.endsWith('.class') || innerLower.endsWith('.java'))
            ) {
              addCustomMob(innerFile);
            } else if (
              (innerLower.includes('/geo/') && innerLower.endsWith('.geo.json')) ||
              (innerLower.includes('/entity/') && innerLower.endsWith('.png') && !innerLower.includes('glow') && !innerLower.includes('eyes'))
            ) {
              addCustomMob(innerFile);
            }
          }
        } catch {
          // Ignora jar interno inválido
        }
      }
    }

    if (dependencies.length === 0) {
      dependencies.push('forge@[14.23.5.2847,)');
    }

    const originalIsForge1122 =
      !isModpack &&
      originalName.toLowerCase().endsWith('.jar') &&
      loader === 'Forge' &&
      sourceMinecraftVersion.includes('1.12.2');

    return {
      success: true,
      fileId: path.basename(filePath),
      originalName,
      fileSize,
      metadata: {
        modName,
        modVersion,
        modAuthor,
        sourceMinecraftVersion,
        loader,
        dependencies,
        contents: detectedContents,
        detectedMobs,
        totalEntries,
        isModpack,
        modpackModCount,
        modpackMods,
        nestedJarCount,
        originalIsForge1122,
        originalModId,
      },
    };
  };

  // Upload em partes (evita erro HTTP 413 do proxy em arquivos maiores que ~10–32 MB)
  const CHUNK_SIZE_BYTES = 3 * 1024 * 1024; // 3 MB por parte
  const chunkUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024 },
  });

  app.post('/api/upload-init', (req: Request, res: Response) => {
    try {
      const { fileName, fileSize } = req.body || {};
      const nameStr = String(fileName || '');
      const lower = nameStr.toLowerCase();
      if (!lower.endsWith('.jar') && !lower.endsWith('.zip')) {
        return res.status(400).json({ error: 'Apenas arquivos .jar ou .zip são permitidos.' });
      }
      const sizeNum = Number(fileSize || 0);
      if (sizeNum <= 0 || sizeNum > 100 * 1024 * 1024) {
        return res.status(400).json({ error: 'O arquivo deve ter entre 1 byte e 100 MB.' });
      }
      const uploadId = `u_${Date.now()}_${Math.round(Math.random() * 1e9)}`;
      return res.json({ uploadId, chunkSize: CHUNK_SIZE_BYTES });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao iniciar envio em partes.' });
    }
  });

  app.post('/api/upload-chunk', (req: Request, res: Response, next: NextFunction) => {
    chunkUpload.single('chunk')(req, res, (err: any) => {
      if (err) {
        return res.status(400).json({ error: err.message || 'Falha ao receber parte do arquivo.' });
      }
      next();
    });
  }, (req: Request, res: Response) => {
    try {
      const uploadId = String(req.body?.uploadId || '');
      const chunkIndex = Number(req.body?.chunkIndex);
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId) || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 100) {
        return res.status(400).json({ error: 'Identificador ou índice de parte inválido.' });
      }
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ error: 'Parte do arquivo vazia.' });
      }
      const partPath = path.resolve(uploadDir, `${uploadId}-${chunkIndex}.part`);
      if (!partPath.startsWith(uploadDir)) {
        return res.status(403).json({ error: 'Acesso negado.' });
      }
      fs.writeFileSync(partPath, req.file.buffer);
      return res.json({ ok: true, chunkIndex });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Erro ao salvar parte do arquivo.' });
    }
  });

  app.post('/api/upload-finalize', (req: Request, res: Response) => {
    try {
      const uploadId = String(req.body?.uploadId || '');
      const originalName = String(req.body?.fileName || 'mod.zip');
      const totalChunks = Number(req.body?.totalChunks);

      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(uploadId) || !Number.isInteger(totalChunks) || totalChunks < 1 || totalChunks > 100) {
        return res.status(400).json({ error: 'Parâmetros inválidos para finalizar o envio.' });
      }

      const lower = originalName.toLowerCase();
      if (!lower.endsWith('.jar') && !lower.endsWith('.zip')) {
        return res.status(400).json({ error: 'Apenas arquivos .jar ou .zip são permitidos.' });
      }

      const safeOrig = originalName.replace(/[^a-zA-Z0-9._-]/g, '_');
      const finalFileName = `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeOrig}`;
      const finalPath = path.resolve(uploadDir, finalFileName);
      if (!finalPath.startsWith(uploadDir)) {
        return res.status(403).json({ error: 'Acesso negado.' });
      }

      const fd = fs.openSync(finalPath, 'w');
      let totalSize = 0;
      const partPaths: string[] = [];
      try {
        for (let i = 0; i < totalChunks; i++) {
          const partPath = path.resolve(uploadDir, `${uploadId}-${i}.part`);
          if (!fs.existsSync(partPath)) {
            throw new Error(`Parte ${i + 1} de ${totalChunks} não encontrada no servidor. Tente enviar novamente.`);
          }
          partPaths.push(partPath);
          const buf = fs.readFileSync(partPath);
          totalSize += buf.length;
          if (totalSize > 100 * 1024 * 1024) {
            throw new Error('O arquivo ultrapassa o limite máximo de 100 MB.');
          }
          fs.writeSync(fd, buf);
        }
      } finally {
        fs.closeSync(fd);
        for (const p of partPaths) {
          try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {}
        }
      }

      try {
        const result = analyzeModFile(finalPath, originalName, totalSize);
        return res.json(result);
      } catch (zipErr) {
        console.warn('Aviso ao ler estrutura do zip/jar:', zipErr);
        return res.status(400).json({
          error: 'Não foi possível abrir o arquivo enviado. Verifique se ele é um .jar ou .zip válido e não está corrompido.'
        });
      }
    } catch (error: any) {
      console.error('Erro ao finalizar upload em partes:', error);
      return res.status(400).json({ error: error.message || 'Falha ao montar o arquivo enviado.' });
    }
  });

  // ETAPA 1 (compatibilidade): Upload direto para arquivos pequenos (.jar ou .zip)
  app.post('/api/upload-mod', (req, res, next) => {
    upload.single('modFile')(req, res, (err: any) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({ error: 'O arquivo ultrapassa o limite máximo de 100 MB.' });
        }
        return res.status(400).json({ error: err.message || 'Arquivo inválido. Envie um .jar ou .zip.' });
      }
      next();
    });
  }, async (req: Request, res: Response) => {
    try {
      if (!req.file) {
        return res.status(400).json({ error: 'Nenhum arquivo .jar ou .zip enviado.' });
      }
      try {
        const result = analyzeModFile(req.file.path, req.file.originalname, req.file.size);
        return res.json(result);
      } catch (zipErr) {
        console.warn('Aviso ao ler estrutura do zip/jar:', zipErr);
        return res.status(400).json({
          error: 'Não foi possível abrir o arquivo enviado. Verifique se ele é um .jar ou .zip válido e não está corrompido.'
        });
      }
    } catch (error: any) {
      console.error('Erro crítico no upload:', error);
      return res.status(500).json({ error: error.message || 'Falha ao processar arquivo enviado.' });
    }
  });

  // ETAPA 2: Relatório de Compatibilidade
  app.post('/api/compatibility-report', async (req: Request, res: Response) => {
    try {
      const {
        modName,
        actionType,
        sourceMinecraftVersion,
        loader,
        disablePlayerInteraction,
        transferToBabyVillagers,
        lockBabyStage,
        lockWeeks,
      } = req.body;

      const isVersionOnly = actionType === 'backport';
      const report = isVersionOnly
        ? {
            green: [
              {
                title: 'Texturas, Sons e Assets Compatíveis',
                description: 'Assets encontrados no arquivo original serão copiados para o projeto Forge 1.12.2.'
              },
              {
                title: 'Estrutura Forge 1.12.2 (mcmod.info + build.gradle)',
                description: 'Arquivos de configuração e metadados gerados no padrão correto da 1.12.2 (Java 8).'
              },
              {
                title: 'Comportamento dos Mobs Preservado (Ação Ignorada)',
                description: 'Como você escolheu apenas alterar a versão de compatibilidade, IA dos mobs, jogador e aldeões bebês não serão modificados.'
              }
            ],
            yellow: [
              {
                title: 'Adaptação de Versão para Forge 1.12.2',
                description: `Mod de origem (${loader || 'desconhecido'} / ${sourceMinecraftVersion || 'versão'}) adaptado para Forge 1.12.2 (Java 8), mantendo entidades e ovos de spawn na aba Diversos.`
              }
            ],
            red: [
              {
                title: 'Compilação Direta para .jar neste Servidor',
                description: 'Este servidor web não tem Java 8 instalado, mas o .zip gerado já vem 100% pronto para gerar o .jar (GitHub Actions na nuvem pelo celular/PC + scripts de 1 clique).'
              },
              {
                title: 'Data Components e Renderização Moderna (1.20+)',
                description: 'Recursos exclusivos de versões recentes (data components, shaders modernos, registries dinâmicos) não existem na 1.12.2.'
              }
            ]
          }
        : {
            green: [
              {
                title: 'Regras de Comportamento dos Mobs (VillagerModHandler)',
                description: 'Eventos Forge 1.12.2 configurados para aplicar as regras escolhidas de interação nos mobs do mod e padrão.'
              },
              {
                title: 'Comando /baby no Chat do Jogo',
                description: 'Registra CommandBaby (FMLServerStartingEvent) para transformar aldeões adultos carregados em bebês ao digitar /baby no chat.'
              },
              {
                title: 'Conversão de Versão Ignorada',
                description: 'Como você escolheu apenas comportamentos dos mobs, a estrutura/versão original do mod é ignorada e focamos apenas nas regras de IA e aldeões bebês.'
              }
            ],
            yellow: [
              {
                title: disablePlayerInteraction || req.body?.disableModMobsPlayerInteraction
                  ? 'Interação com o Jogador Desativada'
                  : 'IA de Entidades 1.12.2',
                description: 'Cancela ataques e interação contra EntityPlayer conforme configurado para os mobs do mod/padrão.'
              },
              {
                title: lockBabyStage
                  ? `Trava de Fase Bebê/Criança (${lockWeeks || 3} semanas)`
                  : 'Crescimento Normal de Aldeões',
                description: lockBabyStage
                  ? `Usa LivingUpdateEvent para manter setGrowingAge negativo por ${lockWeeks || 3} semanas no tempo do jogo.`
                  : 'Aldeões crescem no tempo padrão do Minecraft.'
              },
              ...(transferToBabyVillagers
                ? [{
                    title: 'Transferir Interação para Aldeões Bebês (isChild)',
                    description: 'Substitui alvo de entidades hostis para EntityVillager com isChild() == true na 1.12.2.'
                  }]
                : [])
            ],
            red: [
              {
                title: 'Compilação Direta para .jar neste Servidor',
                description: 'Este servidor web não tem Java 8 instalado, mas o .zip gerado já vem 100% pronto para gerar o .jar (GitHub Actions na nuvem pelo celular/PC + scripts de 1 clique).'
              }
            ]
          };

      return res.json(report);
    } catch (error: any) {
      console.error('Erro no relatório:', error);
      return res.status(500).json({ error: error.message || 'Falha ao gerar relatório de compatibilidade.' });
    }
  });

  // ETAPA 3 & 4: Adaptação de Código e Geração do Projeto Forge 1.12.2 (.zip)
  app.post('/api/process-and-compile', async (req: Request, res: Response) => {
    try {
      const {
        fileId,
        modName,
        originalModId,
        actionType,
        customInstructions,
        selectedMobs,
        disablePlayerInteraction,
        disableModMobsPlayerInteraction = true,
        transferToBabyVillagers,
        lockBabyStage,
        lockWeeks,
      } = req.body;

      if (!modName || !String(modName).trim()) {
        return res.status(400).json({ error: 'Defina o nome do mod antes de gerar o projeto.' });
      }

      const safeFileId = fileId ? path.basename(String(fileId)) : '';
      const jarPath = safeFileId ? path.resolve(uploadDir, safeFileId) : '';
      const modId = sanitizeModId(String(modName));
      const className = modId
        .split('_')
        .filter(Boolean)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join('') || 'AdaptedMod';
      const clampedWeeks = Math.min(4, Math.max(2, Number(lockWeeks) || 3));
      const activeMobs: string[] = (Array.isArray(selectedMobs) ? selectedMobs : [])
        .filter((m: any) => m && m.enabled)
        .map((m: any) => String(m.name));

      const logs: string[] = [];
      logs.push(`[1/4] Lendo arquivo enviado (${safeFileId || 'não informado'}) sem executá-lo...`);

      const copiedAssets: string[] = [];
      const foundClasses: string[] = [];
      if (jarPath && fs.existsSync(jarPath)) {
        try {
          const inputZip = new AdmZip(jarPath);
          const entries = inputZip.getEntries();
          logs.push(`Arquivos encontrados no pacote original: ${entries.length}`);
          for (const entry of entries) {
            if (entry.isDirectory) continue;
            const lower = entry.entryName.toLowerCase();
            if (lower.endsWith('.class') || lower.endsWith('.java')) {
              foundClasses.push(entry.entryName);
            }
            if (
              lower.startsWith('assets/') &&
              (lower.endsWith('.png') || lower.endsWith('.json') || lower.endsWith('.ogg') || lower.endsWith('.lang') || lower.endsWith('.mcmeta'))
            ) {
              copiedAssets.push(entry.entryName);
            }
          }
          logs.push(`Classes/fontes identificadas: ${foundClasses.length} | Assets aproveitáveis: ${copiedAssets.length}`);
        } catch {
          logs.push(`Aviso: não foi possível extrair itens adicionais do pacote original.`);
        }
      }

      const isVersionOnly = actionType === 'backport';
      const actionMode: 'version_only' | 'mob_behavior' = isVersionOnly ? 'version_only' : 'mob_behavior';

      if (isVersionOnly) {
        logs.push(`[2/4] Modo APENAS VERSÃO DE COMPATIBILIDADE (1.12.2 Forge): comportamento dos mobs e aldeões bebês IGNORADOS.`);
        if (customInstructions) {
          logs.push(`• Instruções extras: "${String(customInstructions).slice(0, 200)}"`);
        }
      } else {
        logs.push(`[2/4] Modo APENAS COMPORTAMENTOS DOS MOBS: conversão/portabilidade de versão IGNORADA; focando apenas em IA dos mobs e aldeões bebês.`);
        logs.push(`• Comando /baby no CHAT DO JOGO ativado (digite T -> /baby dentro do Minecraft).`);
        if (lockBabyStage) {
          logs.push(`• Trava de fase bebê/criança configurada para ${clampedWeeks} semanas.`);
        }
        if (disablePlayerInteraction) {
          logs.push(`• Desativação de interação/ataque contra o Jogador (EntityPlayer) aplicada.`);
        }
        if (transferToBabyVillagers) {
          logs.push(`• Redirecionamento de alvo para Aldeões Bebês (EntityVillager.isChild()) aplicado.`);
        }
        if (activeMobs.length > 0) {
          logs.push(`• Mobs ativados: ${activeMobs.join(', ')}`);
        }
        if (customInstructions) {
          logs.push(`• Instruções extras: "${String(customInstructions).slice(0, 200)}"`);
        }
      }

      const normalizedMobs: MobConfig[] = (Array.isArray(selectedMobs) ? selectedMobs : []).map((m: any) => ({
        id: String(m.id || ''),
        name: String(m.name || m.id || 'Mob'),
        type: m.type === 'custom' ? 'custom' : 'vanilla',
        enabled: Boolean(m.enabled),
        interaction: ['default', 'ignore_player', 'target_baby_villagers', 'disable_all'].includes(m.interaction)
          ? m.interaction
          : 'default',
        textureLocation: typeof m.textureLocation === 'string' ? m.textureLocation : undefined,
      }));

      // Verifica se o arquivo enviado já é um .jar Forge 1.12.2 para preservá-lo integralmente (mobs, ovos de spawn, itens e blocos)
      let preserveOriginal1122Jar = false;
      if (jarPath && fs.existsSync(jarPath) && safeFileId.toLowerCase().endsWith('.jar')) {
        try {
          const checkZip = new AdmZip(jarPath);
          const mcmodEntry = checkZip.getEntry('mcmod.info');
          if (mcmodEntry) {
            const info = JSON.parse(mcmodEntry.getData().toString('utf8'));
            const modData = Array.isArray(info) ? info[0] : (info.modList ? info.modList[0] : info);
            const mcVer = String(modData?.mcversion || '1.12.2');
            if (mcVer.includes('1.12.2')) {
              preserveOriginal1122Jar = true;
            }
          }
        } catch {
          // Segue geração padrão caso mcmod.info não exista/seja inválido
        }
      }

      const customMobsIgnore = isVersionOnly
        ? []
        : normalizedMobs.filter((m) => m.type === 'custom' && m.enabled && m.interaction === 'ignore_player').map((m) => m.name);
      const customMobsBaby = isVersionOnly
        ? []
        : normalizedMobs.filter((m) => m.type === 'custom' && m.enabled && m.interaction === 'target_baby_villagers').map((m) => m.name);
      const customMobsDisabled = isVersionOnly
        ? []
        : normalizedMobs.filter((m) => m.type === 'custom' && (!m.enabled || m.interaction === 'disable_all')).map((m) => m.name);
      const registeredSpawnEggMobs =
        preserveOriginal1122Jar || !isVersionOnly
          ? []
          : normalizedMobs.filter((m) => m.type === 'custom' && m.enabled);

      if (isVersionOnly) {
        if (preserveOriginal1122Jar) {
          logs.push(`• Mod original já é Forge 1.12.2: preservando todos os mobs, ovos de spawn (aba Diversos), itens e texturas originais sem alterar comportamentos.`);
        } else if (registeredSpawnEggMobs.length > 0) {
          logs.push(`• Registrando ${registeredSpawnEggMobs.length} mob(s) para Forge 1.12.2 com Ovo de Spawn automático na aba Diversos (comportamento padrão preservado).`);
        }
      } else {
        if (preserveOriginal1122Jar) {
          logs.push(`• Mod original 1.12.2 mantido intacto enquanto aplicamos as regras de comportamento escolhidas.`);
        }
        if (customMobsIgnore.length > 0) {
          logs.push(`• Mobs personalizados configurados para ignorar jogador: ${customMobsIgnore.join(', ')}`);
        }
        if (customMobsBaby.length > 0) {
          logs.push(`• Mobs personalizados focados em aldeões bebês: ${customMobsBaby.join(', ')}`);
        }
        if (customMobsDisabled.length > 0) {
          logs.push(`• Mobs personalizados com interação/ataque desativados: ${customMobsDisabled.join(', ')}`);
        }
        if (disableModMobsPlayerInteraction) {
          logs.push(`• Interação com o Jogador desativada para TODOS os mobs exclusivos do mod.`);
        }
      }

      let generatedCode = buildForgeMainJava({
        modId,
        modName: String(modName).trim(),
        className,
        disablePlayerInteraction: isVersionOnly ? false : Boolean(disablePlayerInteraction),
        disableModMobsPlayerInteraction: isVersionOnly ? false : Boolean(disableModMobsPlayerInteraction),
        originalModId: originalModId ? String(originalModId) : '',
        transferToBabyVillagers: isVersionOnly ? false : Boolean(transferToBabyVillagers),
        lockBabyStage: isVersionOnly ? false : Boolean(lockBabyStage),
        lockWeeks: clampedWeeks,
        enableBabyCommand: !isVersionOnly,
        selectedMobs: normalizedMobs,
        preserveOriginal1122Jar,
        actionMode,
      });

      // Tenta complementar com IA usando o modelo rápido gemini-helium com timeout de 10s
      let aiNotes = '';
      if (process.env.GEMINI_API_KEY) {
        try {
          logs.push(`[3/4] Gerando notas técnicas para o modo selecionado...`);
          const sampleClasses = foundClasses.slice(0, 25).join('\n');
          const aiPrompt = isVersionOnly
            ? `Resuma em português, em até 6 tópicos curtos, o que revisar ao compilar o mod "${modName}" apenas para compatibilidade Forge 1.12.2 (Java 8). Comportamento dos mobs e aldeões bebês foi IGNORADO pelo usuário.
Instruções extras: ${customInstructions || 'Nenhuma'}.
Amostra de classes encontradas:\n${sampleClasses || 'Nenhuma listada'}`
            : `Resuma em português, em até 6 tópicos curtos, como funcionam as regras de comportamento de mobs aplicadas em Forge 1.12.2 (Java 8) para "${modName}" (alteração de versão IGNORADA).
Desativar jogador (geral): ${Boolean(disablePlayerInteraction)}.
Desativar jogador (mobs exclusivos do mod): ${Boolean(disableModMobsPlayerInteraction)}.
Transferir para aldeões bebês: ${Boolean(transferToBabyVillagers)}.
Travar fase bebê por ${clampedWeeks} semanas: ${Boolean(lockBabyStage)}.
Comando /baby no chat: SIM.
Regras de mobs: ignorar jogador=[${customMobsIgnore.join(', ') || 'nenhum'}], focar bebês=[${customMobsBaby.join(', ') || 'nenhum'}], desativar=[${customMobsDisabled.join(', ') || 'nenhum'}].`;

          const interaction = await Promise.race([
            ai.interactions.create({
              model: 'gemini-helium',
              input: aiPrompt,
              system_instruction: 'Você é um desenvolvedor experiente de Minecraft Forge 1.12.2. Seja objetivo, claro e honesto em português.',
              store: false,
            }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Tempo limite excedido ao gerar notas extras.')), 10000)
            ),
          ]);

          if (interaction.output_text) {
            aiNotes = interaction.output_text.trim();
            logs.push(`Notas técnicas geradas com sucesso.`);
          }
        } catch (aiErr: any) {
          console.warn('Aviso: IA indisponível para notas extras:', aiErr?.message || aiErr);
          logs.push(`Aviso: não foi possível gerar notas extras da IA; mantendo código Forge 1.12.2 padrão.`);
        }
      } else {
        logs.push(`[3/4] Código Forge 1.12.2 gerado exclusivamente para o modo escolhido.`);
      }

      // Etapa 4: Verifica compilação real (sem fingir Gradle se não existir!)
      if (!canCompileLocally) {
        logs.push(`[4/4] Aviso honesto: Java 8, Gradle, CFR e Forge MDK 1.12.2 NÃO estão instalados neste servidor web.`);
        logs.push(`Portanto, não foi possível compilar um .jar executável aqui.`);
        logs.push(`Empacotando projeto-fonte REAL Forge 1.12.2 (.zip) com build.gradle, mcmod.info e ${className}.java...`);
      }

      const sourceZipFilename = `${modId}-1.12.2-forge-projeto.zip`;
      const sourceZipPath = path.resolve(outputDir, sourceZipFilename);
      const outputZip = new AdmZip();

      const effectiveModId = preserveOriginal1122Jar ? `${modId}_adaptado`.slice(0, 64) : modId;
      const mcmodInfo = [
        {
          modid: effectiveModId,
          name: String(modName).trim(),
          description: isVersionOnly
            ? 'Projeto adaptado para compatibilidade com Minecraft 1.12.2 Forge (Java 8), preservando o comportamento original dos mobs.'
            : 'Módulo Forge 1.12.2 focado em comportamento dos mobs, interação com aldeões bebês e comando /baby no chat.',
          version: '1.0.0',
          mcversion: '1.12.2',
          authorList: ['Portador de Mods Minecraft'],
        },
      ];

      outputZip.addFile(
        `src/main/java/com/portador/${modId}/${className}.java`,
        Buffer.from(generatedCode, 'utf8')
      );
      outputZip.addFile(
        'src/main/resources/mcmod.info',
        Buffer.from(JSON.stringify(mcmodInfo, null, 2), 'utf8')
      );
      outputZip.addFile(
        'src/main/resources/pack.mcmeta',
        Buffer.from(
          JSON.stringify(
            { pack: { description: `${String(modName).trim()} resources`, pack_format: 3 } },
            null,
            2
          ),
          'utf8'
        )
      );

      // Arquivos de tradução (.lang) para os nomes dos mobs e ovos de invocação aparecerem legíveis na aba Diversos
      if (registeredSpawnEggMobs.length > 0) {
        const langEnLines = registeredSpawnEggMobs.map((m) => {
          const eid = sanitizeModId(m.id);
          return `entity.${effectiveModId}.${eid}.name=${m.name}`;
        });
        const langPtLines = registeredSpawnEggMobs.map((m) => {
          const eid = sanitizeModId(m.id);
          return `entity.${effectiveModId}.${eid}.name=${m.name}`;
        });
        outputZip.addFile(
          `src/main/resources/assets/${effectiveModId}/lang/en_us.lang`,
          Buffer.from(langEnLines.join('\n') + '\n', 'utf8')
        );
        outputZip.addFile(
          `src/main/resources/assets/${effectiveModId}/lang/pt_br.lang`,
          Buffer.from(langPtLines.join('\n') + '\n', 'utf8')
        );
      }

      if (preserveOriginal1122Jar && jarPath && fs.existsSync(jarPath)) {
        outputZip.addFile('libs/mod-original.jar', fs.readFileSync(jarPath));
      }

      outputZip.addFile(
        'build.gradle',
        Buffer.from(buildGradleScript(modId, String(modName).trim(), preserveOriginal1122Jar), 'utf8')
      );
      outputZip.addFile(
        'settings.gradle',
        Buffer.from(`rootProject.name = '${modId}'\n`, 'utf8')
      );
      outputZip.addFile(
        'gradle.properties',
        Buffer.from('org.gradle.jvmargs=-Xmx3G\norg.gradle.daemon=false\n', 'utf8')
      );
      outputZip.addFile(
        '.gitignore',
        Buffer.from('.gradle/\n.gradle-local/\nbuild/\nrun/\n*.log\n', 'utf8')
      );
      const githubWorkflowYml = buildGithubWorkflowYml(modId);
      outputZip.addFile(
        '.github/workflows/build.yml',
        Buffer.from(githubWorkflowYml, 'utf8')
      );
      outputZip.addFile(
        'COPIAR_PARA_GITHUB_ACTIONS.yml',
        Buffer.from(githubWorkflowYml, 'utf8')
      );
      outputZip.addFile(
        'COMPILAR_MOD.bat',
        Buffer.from(buildWindowsBat(modId), 'utf8')
      );
      outputZip.addFile(
        'compilar_mod.sh',
        Buffer.from(buildLinuxSh(modId), 'utf8')
      );

      const babySection = isVersionOnly
        ? `## Modo Selecionado: Apenas Versão de Compatibilidade (1.12.2 Forge)
- O comportamento original dos mobs, interação com jogador e aldeões bebês foi preservado sem modificações.`
        : `## Como usar o comando /baby no jogo
1. Entre no seu mundo do Minecraft 1.12.2 Forge com o \`.jar\` na pasta \`mods\`.
2. Aperte **T** para abrir o **chat do jogo**.
3. Digite \`/baby\` e pressione Enter.
4. Todos os aldeões adultos carregados no mundo serão transformados em bebês${lockBabyStage ? ` e ficarão travados nessa fase por ${clampedWeeks} semanas (no tempo do jogo).` : '.'}`;

      const readme = `# ${String(modName).trim()} — Projeto Pronto para Gerar .jar (Forge 1.12.2)

## Opção 1: Gerar o .jar no GitHub pelo Celular ou PC (SEM pasta oculta!)
Se o GitHub não deixar você enviar pastas ou ocultar a pasta \`.github/\`:
1. Crie um repositório novo no [GitHub](https://github.com/new) (público ou privado).
2. Envie **apenas o arquivo \`.zip\` baixado** direto para o repositório (Add file → Upload files).
3. No repositório, clique na aba **Actions** → **set up a workflow yourself**.
4. Cole o conteúdo do arquivo \`COPIAR_PARA_GITHUB_ACTIONS.yml\` (ou copie direto da tela do site) e clique em **Commit changes**.
5. Quando terminar, baixe o \`.jar\` direto na seção **Releases** do repositório (sem \`.zip\`), ou em **Actions → Artifacts** (se vier como \`...-jar.zip\`, basta extrair esse \`.zip\` para pegar o \`.jar\` de dentro).

## Opção 2: Gerar o .jar com 1 Clique no seu PC
1. Instale o **Java 8 (JDK 8)** — ex.: [Eclipse Temurin 8](https://adoptium.net).
2. Extraia este \`.zip\` em uma pasta.
3. Execute:
   - **Windows**: dê duplo clique em \`COMPILAR_MOD.bat\`
   - **Linux / macOS**: rode \`chmod +x compilar_mod.sh && ./compilar_mod.sh\`
4. O script baixa o Gradle 4.10.3 automaticamente e gera o \`.jar\` em \`build/libs/\`.

${babySection}

## Notas Técnicas
${aiNotes || 'Projeto configurado exclusivamente para o modo escolhido.'}
`;
      outputZip.addFile('LEIA-ME.md', Buffer.from(readme, 'utf8'));
      logs.push(`Incluídos no .zip: .github/workflows/build.yml, COPIAR_PARA_GITHUB_ACTIONS.yml, COMPILAR_MOD.bat, compilar_mod.sh, build.gradle (ForgeGradle 2.3 atualizado), settings.gradle e gradle.properties.`);

      // Copia assets aproveitáveis apenas no modo Versão de Compatibilidade (quando não é 1.12.2 original)
      if (isVersionOnly && !preserveOriginal1122Jar && jarPath && fs.existsSync(jarPath) && copiedAssets.length > 0) {
        try {
          const inputZip = new AdmZip(jarPath);
          const sortedAssets = [...copiedAssets].sort((a, b) => {
            const aEnt = /textures\/(entity|entities|mob|mobs)\//i.test(a) ? 0 : 1;
            const bEnt = /textures\/(entity|entities|mob|mobs)\//i.test(b) ? 0 : 1;
            return aEnt - bEnt;
          });
          let copiedCount = 0;
          for (const assetPath of sortedAssets.slice(0, 2000)) {
            const entry = inputZip.getEntry(assetPath);
            if (entry && !entry.isDirectory) {
              outputZip.addFile(`src/main/resources/${assetPath}`, entry.getData());
              copiedCount++;
            }
          }
          logs.push(`Assets copiados para src/main/resources/: ${copiedCount}`);
        } catch {
          logs.push(`Aviso: não foi possível copiar todos os assets originais.`);
        }
      } else if (!isVersionOnly && !preserveOriginal1122Jar) {
        logs.push(`Cópia de assets/portabilidade de versão ignorada (modo focado apenas em comportamentos dos mobs).`);
      }

      outputZip.writeZip(sourceZipPath);
      const sourceZipSize = fs.statSync(sourceZipPath).size;
      const sourceZipSizeMb = (sourceZipSize / (1024 * 1024)).toFixed(2);
      logs.push(`Pacote-fonte gerado com sucesso: ${sourceZipFilename} (${sourceZipSizeMb} MB)`);

      // Se o .zip passar de 20 MB, divide automaticamente em partes de 18 MB (abaixo do limite de 25 MB do navegador no GitHub)
      const splitParts: Array<{ name: string; size: number; url: string }> = [];
      const SPLIT_THRESHOLD_BYTES = 20 * 1024 * 1024;
      const PART_SIZE_BYTES = 18 * 1024 * 1024;
      if (sourceZipSize > SPLIT_THRESHOLD_BYTES) {
        const fullBuffer = fs.readFileSync(sourceZipPath);
        const totalParts = Math.ceil(fullBuffer.length / PART_SIZE_BYTES);
        for (let idx = 0; idx < totalParts; idx++) {
          const start = idx * PART_SIZE_BYTES;
          const end = Math.min(start + PART_SIZE_BYTES, fullBuffer.length);
          const chunk = fullBuffer.subarray(start, end);
          const partSuffix = String(idx + 1).padStart(2, '0');
          const partFilename = `${sourceZipFilename}.part${partSuffix}`;
          const partPath = path.resolve(outputDir, partFilename);
          fs.writeFileSync(partPath, chunk);
          splitParts.push({
            name: partFilename,
            size: chunk.length,
            url: `/api/download/${partFilename}`,
          });
        }
        logs.push(
          `Arquivo acima de 20 MB (${sourceZipSizeMb} MB): dividido automaticamente em ${splitParts.length} partes de até 18 MB (.part01, .part02...) para caber no upload web de 25 MB do GitHub.`
        );
      }

      // Para mods que já são Forge 1.12.2, gera também um Addon Leve (< 1 MB) sem embutir o .jar grande dentro
      let lightAddonZipUrl: string | null = null;
      let lightAddonZipSize: number | null = null;
      if (preserveOriginal1122Jar) {
        const lightAddonFilename = `${modId}-addon-leve-1.12.2.zip`;
        const lightAddonPath = path.resolve(outputDir, lightAddonFilename);
        const lightZip = new AdmZip();
        lightZip.addFile(
          `src/main/java/com/portador/${modId}/${className}.java`,
          Buffer.from(generatedCode, 'utf8')
        );
        lightZip.addFile('src/main/resources/mcmod.info', Buffer.from(JSON.stringify(mcmodInfo, null, 2), 'utf8'));
        lightZip.addFile(
          'src/main/resources/pack.mcmeta',
          Buffer.from(
            JSON.stringify({ pack: { description: `${String(modName).trim()} addon`, pack_format: 3 } }, null, 2),
            'utf8'
          )
        );
        lightZip.addFile(
          'build.gradle',
          Buffer.from(buildGradleScript(modId, String(modName).trim(), false), 'utf8')
        );
        lightZip.addFile('settings.gradle', Buffer.from(`rootProject.name = '${modId}'\n`, 'utf8'));
        lightZip.addFile('gradle.properties', Buffer.from('org.gradle.jvmargs=-Xmx3G\norg.gradle.daemon=false\n', 'utf8'));
        lightZip.addFile('.gitignore', Buffer.from('.gradle/\n.gradle-local/\nbuild/\nrun/\n*.log\n', 'utf8'));
        lightZip.addFile('.github/workflows/build.yml', Buffer.from(githubWorkflowYml, 'utf8'));
        lightZip.addFile('COPIAR_PARA_GITHUB_ACTIONS.yml', Buffer.from(githubWorkflowYml, 'utf8'));
        lightZip.addFile('COMPILAR_MOD.bat', Buffer.from(buildWindowsBat(modId), 'utf8'));
        lightZip.addFile('compilar_mod.sh', Buffer.from(buildLinuxSh(modId), 'utf8'));
        lightZip.addFile('LEIA-ME.md', Buffer.from(readme, 'utf8'));
        lightZip.writeZip(lightAddonPath);
        lightAddonZipUrl = `/api/download/${lightAddonFilename}`;
        lightAddonZipSize = fs.statSync(lightAddonPath).size;
        logs.push(
          `Gerado também Addon Leve (${(lightAddonZipSize / 1024).toFixed(0)} KB): ${lightAddonFilename} (compile no GitHub e coloque o .jar gerado junto com o .jar original na pasta mods/).`
        );
      }

      return res.json({
        success: true,
        compiled: false,
        actionType: isVersionOnly ? 'backport' : 'villager_and_baby',
        compilationAvailable: canCompileLocally,
        compilationNote: isVersionOnly
          ? 'Modo Versão de Compatibilidade (1.12.2 Forge): comportamento dos mobs preservado e .zip pronto para gerar o .jar via GitHub Actions ou 1-clique no PC.'
          : 'Modo Comportamentos dos Mobs: regras de IA, interação e comando /baby aplicados (alteração de versão ignorada) e .zip pronto para gerar o .jar.',
        logs,
        attempts: 0,
        downloadUrl: null,
        sourceZipUrl: `/api/download/${sourceZipFilename}`,
        sourceZipSize,
        splitParts,
        lightAddonZipUrl,
        lightAddonZipSize,
        generatedCode,
        githubWorkflowYml,
        mainFileName: `src/main/java/com/portador/${modId}/${className}.java`,
        aiNotes,
        summary: {
          kept: isVersionOnly ? copiedAssets.length : 0,
          adapted: isVersionOnly
            ? Math.max(1, registeredSpawnEggMobs.length)
            : 1 + (lockBabyStage ? 1 : 0) + (disablePlayerInteraction || disableModMobsPlayerInteraction ? 1 : 0) + (transferToBabyVillagers ? 1 : 0),
          cut: foundClasses.length,
          dependencies: ['Forge 1.12.2 (14.23.5.2847)', 'Java 8 (JDK 8)', 'Forge MDK 1.12.2'],
        },
      });
    } catch (error: any) {
      console.error('Erro na geração do projeto:', error);
      return res.status(500).json({ error: error.message || 'Falha ao gerar o projeto adaptado.' });
    }
  });

  // Rota segura para download dos arquivos gerados
  app.get('/api/download/:filename', (req: Request, res: Response) => {
    try {
      const safeName = path.basename(String(req.params.filename || ''));
      if (!safeName) {
        return res.status(400).json({ error: 'Nome de arquivo inválido.' });
      }
      const filePath = path.resolve(outputDir, safeName);
      if (!filePath.startsWith(outputDir)) {
        return res.status(403).json({ error: 'Acesso negado.' });
      }
      if (fs.existsSync(filePath)) {
        return res.download(filePath, safeName);
      }
      return res.status(404).json({ error: 'Arquivo não encontrado ou já expirado (limpeza automática após 1 hora).' });
    } catch (err: any) {
      return res.status(500).json({ error: err.message || 'Erro no download.' });
    }
  });

  // Garante resposta JSON (nunca HTML) para qualquer rota /api inexistente
  app.use('/api', (_req: Request, res: Response) => {
    return res.status(404).json({ error: 'Rota de API não encontrada no servidor.' });
  });

  // Handler global de erros para devolver JSON em vez de HTML nas chamadas /api
  app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      console.error('Erro capturado na rota API:', req.path, err?.message || err);
      const status = typeof err?.status === 'number' ? err.status : 500;
      return res.status(status).json({
        error: err?.message || 'Erro interno ao processar a solicitação no servidor.'
      });
    }
    return next(err);
  });

  // Em produção serve dist/ estático; em desenvolvimento usa middleware do Vite
  const distDir = path.resolve(__dirname, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  if (process.env.NODE_ENV === 'production' && fs.existsSync(distIndex)) {
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      return res.sendFile(distIndex);
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = process.env.PORT || 3000;
  app.listen(port, () => {
    console.log(`Portador de Mods rodando na porta ${port}`);
  });
}

startServer().catch(err => {
  console.error('Erro ao iniciar servidor:', err);
});
