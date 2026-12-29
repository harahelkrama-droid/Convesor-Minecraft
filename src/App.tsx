import React, { useState, useEffect, useRef } from 'react';
import { 
  Wrench, Upload, FileCode, CheckCircle2, AlertTriangle, XCircle, 
  Download, RefreshCw, Layers, Cpu, Server, Terminal, ShieldAlert, 
  ArrowRight, Check, Sparkles, FolderArchive, History, Play, Baby, Users, CheckSquare, Square, UserX, Clock, Copy, MessageSquare,
  Plus, Trash2
} from 'lucide-react';

interface MobItem {
  id: string;
  name: string;
  type?: 'vanilla' | 'custom';
  enabled: boolean;
  interaction?: 'default' | 'ignore_player' | 'target_baby_villagers' | 'disable_all';
  textureLocation?: string;
}

interface ModMetadata {
  modName: string;
  modVersion: string;
  modAuthor: string;
  sourceMinecraftVersion: string;
  loader: string;
  dependencies: string[];
  contents: {
    blocks: number;
    items: number;
    entities: number;
    biomes: number;
    recipes: number;
    guis: number;
  };
  detectedMobs?: MobItem[];
  isModpack?: boolean;
  modpackModCount?: number;
  modpackMods?: string[];
  nestedJarCount?: number;
  originalIsForge1122?: boolean;
  originalModId?: string;
}

interface CompatibilityReport {
  green: Array<{ title: string; description: string }>;
  yellow: Array<{ title: string; description: string }>;
  red: Array<{ title: string; description: string }>;
}

interface ProcessResult {
  compiled?: boolean;
  actionType?: 'backport' | 'villager_and_baby';
  compilationAvailable?: boolean;
  compilationNote?: string;
  downloadUrl: string | null;
  sourceZipUrl: string;
  sourceZipSize?: number;
  splitParts?: Array<{ name: string; size: number; url: string }>;
  lightAddonZipUrl?: string | null;
  lightAddonZipSize?: number | null;
  generatedCode?: string;
  githubWorkflowYml?: string;
  mainFileName?: string;
  aiNotes?: string;
  logs: string[];
  attempts: number;
  summary: {
    kept: number;
    adapted: number;
    cut: number;
    dependencies: string[];
  };
}

interface ServerStatus {
  canCompileLocally: boolean;
  mode: string;
  message: string;
}

interface HistoryItem {
  id: string;
  name: string;
  version: string;
  date: string;
  downloadUrl: string;
}

export default function App() {
  const [step, setStep] = useState<'upload' | 'analysis' | 'compatibility' | 'processing' | 'result'>('upload');
  
  // Upload State
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadStatusText, setUploadStatusText] = useState('');
  const [uploadError, setUploadError] = useState('');
  const [fileId, setFileId] = useState('');
  const [metadata, setMetadata] = useState<ModMetadata | null>(null);

  // Customization Goal State
  const [actionType, setActionType] = useState<'backport' | 'villager_and_baby'>('villager_and_baby');
  const [customInstructions, setCustomInstructions] = useState('');
  const [selectedMobs, setSelectedMobs] = useState<MobItem[]>([]);
  const [newMobName, setNewMobName] = useState('');
  const [newMobId, setNewMobId] = useState('');
  const [disablePlayerInteraction, setDisablePlayerInteraction] = useState(true);
  const [disableModMobsPlayerInteraction, setDisableModMobsPlayerInteraction] = useState(true);
  const [transferToBabyVillagers, setTransferToBabyVillagers] = useState(true);
  const [lockBabyStage, setLockBabyStage] = useState(true);
  const [lockWeeks, setLockWeeks] = useState<number>(3); // 2 a 4 semanas

  // Compatibility Report State
  const [report, setReport] = useState<CompatibilityReport | null>(null);
  const [isLoadingReport, setIsLoadingReport] = useState(false);

  // Processing State
  const [logs, setLogs] = useState<string[]>([]);
  const [processResult, setProcessResult] = useState<ProcessResult | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // History & Server Status State
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [serverStatus, setServerStatus] = useState<ServerStatus | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [copiedWorkflow, setCopiedWorkflow] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const safeFetchJson = async (url: string, options?: RequestInit) => {
    const res = await fetch(url, {
      ...options,
      headers: {
        Accept: 'application/json',
        ...(options?.headers || {}),
      },
    });
    const rawText = await res.text();
    let data: any = null;
    try {
      data = rawText ? JSON.parse(rawText) : {};
    } catch {
      const looksLikeHtml = /^\s*<!doctype|^\s*<html/i.test(rawText);
      if (res.status === 413) {
        throw new Error('O envio ultrapassou o limite de tamanho da requisição (erro 413). Tente novamente.');
      }
      if (looksLikeHtml) {
        throw new Error(
          `O servidor respondeu com HTML (status ${res.status}) em vez de JSON. Isso acontece quando o servidor está reiniciando, fora do ar ou a rota da API não está disponível neste link. Tente novamente em alguns segundos.`
        );
      }
      throw new Error(`Resposta inesperada do servidor (status ${res.status}). Tente novamente.`);
    }
    if (!res.ok) {
      throw new Error(data?.error || `Falha na requisição (status ${res.status}).`);
    }
    return data;
  };

  useEffect(() => {
    safeFetchJson('/api/status')
      .then((d) => setServerStatus(d))
      .catch(() => {
        setServerStatus({
          canCompileLocally: false,
          mode: 'source_only',
          message: 'Modo projeto-fonte: gera o código adaptado para Forge 1.12.2 (.zip).'
        });
      });
  }, []);

  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      const ext = file.name.toLowerCase();
      if (ext.endsWith('.jar') || ext.endsWith('.zip')) {
        setSelectedFile(file);
        setUploadError('');
      } else {
        setUploadError('Por favor, envie apenas arquivos com extensão .jar ou .zip');
      }
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const file = e.target.files[0];
      const ext = file.name.toLowerCase();
      if (ext.endsWith('.jar') || ext.endsWith('.zip')) {
        setSelectedFile(file);
        setUploadError('');
      } else {
        setUploadError('Por favor, envie apenas arquivos com extensão .jar ou .zip');
      }
    }
  };

  const handleUploadAndAnalyze = async () => {
    if (!selectedFile) return;
    if (selectedFile.size > 100 * 1024 * 1024) {
      setUploadError('O arquivo ultrapassa o limite máximo de 100 MB.');
      return;
    }

    setIsUploading(true);
    setUploadProgress(0);
    setUploadStatusText('Iniciando envio...');
    setUploadError('');

    try {
      const CHUNK_SIZE = 3 * 1024 * 1024; // 3 MB por parte (evita erro HTTP 413)
      let data: any;

      if (selectedFile.size <= CHUNK_SIZE) {
        setUploadStatusText('Enviando arquivo...');
        setUploadProgress(50);
        const formData = new FormData();
        formData.append('modFile', selectedFile);
        data = await safeFetchJson('/api/upload-mod', {
          method: 'POST',
          body: formData
        });
      } else {
        const initData = await safeFetchJson('/api/upload-init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileName: selectedFile.name, fileSize: selectedFile.size })
        });
        const uploadId = initData.uploadId;
        const serverChunkSize = initData.chunkSize || CHUNK_SIZE;
        const totalChunks = Math.ceil(selectedFile.size / serverChunkSize);

        for (let i = 0; i < totalChunks; i++) {
          const start = i * serverChunkSize;
          const end = Math.min(start + serverChunkSize, selectedFile.size);
          const blob = selectedFile.slice(start, end);
          const chunkForm = new FormData();
          chunkForm.append('uploadId', uploadId);
          chunkForm.append('chunkIndex', String(i));
          chunkForm.append('chunk', blob, `part-${i}`);

          setUploadStatusText(`Enviando parte ${i + 1} de ${totalChunks}...`);
          await safeFetchJson('/api/upload-chunk', {
            method: 'POST',
            body: chunkForm
          });
          setUploadProgress(Math.round(((i + 1) / totalChunks) * 90));
        }

        setUploadStatusText('Montando e analisando mobs do arquivo...');
        data = await safeFetchJson('/api/upload-finalize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId, fileName: selectedFile.name, totalChunks })
        });
      }

      setUploadProgress(100);
      setFileId(data.fileId);
      setMetadata(data.metadata);
      if (data.metadata?.detectedMobs) {
        setSelectedMobs(data.metadata.detectedMobs);
      }
      setStep('analysis');
    } catch (err: any) {
      setUploadError(err.message || 'Erro ao enviar mod');
    } finally {
      setIsUploading(false);
      setUploadStatusText('');
    }
  };

  const toggleMobEnabled = (id: string) => {
    setSelectedMobs(prev => prev.map(m => m.id === id ? { ...m, enabled: !m.enabled } : m));
  };

  const updateMobInteraction = (id: string, interaction: MobItem['interaction']) => {
    setSelectedMobs(prev => prev.map(m => m.id === id ? { ...m, interaction } : m));
  };

  const handleAddCustomMob = () => {
    const cleanName = newMobName.trim();
    if (!cleanName) return;
    const rawId = (newMobId.trim() || cleanName)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9_]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
    if (!rawId || selectedMobs.some(m => m.id === rawId)) return;
    setSelectedMobs(prev => [
      ...prev,
      {
        id: rawId,
        name: cleanName,
        type: 'custom',
        enabled: true,
        interaction: 'ignore_player',
      }
    ]);
    setNewMobName('');
    setNewMobId('');
  };

  const applyInteractionToAllCustomMobs = (interaction: MobItem['interaction']) => {
    setSelectedMobs(prev =>
      prev.map(m => (m.type === 'custom' ? { ...m, enabled: true, interaction } : m))
    );
  };

  const handleRemoveCustomMob = (id: string) => {
    setSelectedMobs(prev => prev.filter(m => m.id !== id));
  };

  const handleFetchCompatibility = async () => {
    if (!metadata) return;
    if (!metadata.modName || !metadata.modName.trim()) {
      alert('Por favor, defina um nome obrigatório para o mod antes de continuar.');
      return;
    }
    setIsLoadingReport(true);
    try {
      const data = await safeFetchJson('/api/compatibility-report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...metadata, actionType, customInstructions, selectedMobs, disablePlayerInteraction, disableModMobsPlayerInteraction, transferToBabyVillagers, lockBabyStage, lockWeeks })
      });
      setReport(data);
      setStep('compatibility');
    } catch (err: any) {
      alert(err.message || 'Falha ao gerar relatório de compatibilidade');
    } finally {
      setIsLoadingReport(false);
    }
  };

  const handleStartProcessing = async () => {
    setStep('processing');
    setIsProcessing(true);
    setLogs(['Iniciando leitura segura do pacote e geração do projeto Forge 1.12.2...']);

    try {
      const data = await safeFetchJson('/api/process-and-compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId, modName: metadata?.modName, originalModId: metadata?.originalModId, actionType, customInstructions, selectedMobs, disablePlayerInteraction, disableModMobsPlayerInteraction, transferToBabyVillagers, lockBabyStage, lockWeeks })
      });

      setLogs(data.logs || []);
      setProcessResult(data);
      
      setHistory(prev => [
        {
          id: Date.now().toString(),
          name: metadata?.modName || 'Mod Minecraft',
          version: metadata?.modVersion || '1.0',
          date: new Date().toLocaleTimeString(),
          downloadUrl: data.sourceZipUrl || data.downloadUrl || ''
        },
        ...prev
      ]);

      setStep('result');
    } catch (err: any) {
      setLogs(prev => [...prev, `[ERRO] ${err.message || 'Falha no processo'}`]);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCopyCode = () => {
    if (!processResult?.generatedCode) return;
    navigator.clipboard.writeText(processResult.generatedCode);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 2000);
  };

  const handleCopyWorkflow = () => {
    if (!processResult?.githubWorkflowYml) return;
    navigator.clipboard.writeText(processResult.githubWorkflowYml);
    setCopiedWorkflow(true);
    setTimeout(() => setCopiedWorkflow(false), 2500);
  };

  return (
    <div className="min-h-screen bg-[#12100e] text-[#f4eee2] flex flex-col font-sans selection:bg-[#4a6b35] selection:text-white">
      {/* Top Header estilo Minecraft */}
      <header className="bg-[#1c1815] border-b-4 border-[#332a22] px-4 sm:px-6 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-2xl">
        <div className="flex items-center space-x-3 w-full sm:w-auto">
          <div className="w-12 h-12 rounded-lg bg-[#3a5a25] border-2 border-[#558237] flex items-center justify-center shadow-inner shrink-0">
            <Wrench className="w-6 h-6 text-[#d8f3dc]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold tracking-wider text-[#e9edc9] uppercase font-mono truncate">Portador de Mods Minecraft</h1>
            <p className="text-xs text-[#a3b18a] truncate">Adaptação para Minecraft 1.12.2 Forge & Java 8</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs font-mono w-full sm:w-auto justify-start sm:justify-end">
          <span className={`px-3 py-1.5 rounded border shadow-sm ${
            serverStatus?.canCompileLocally
              ? 'bg-[#283618] text-[#ccd5ae] border-[#606c38]'
              : 'bg-[#3a3027] text-[#e9edc9] border-[#8b6f47]'
          }`}>
            {serverStatus?.canCompileLocally
              ? 'Compilador: Java 8 + Gradle'
              : 'Modo: Projeto-Fonte (.zip Forge 1.12.2)'}
          </span>
          {history.length > 0 && (
            <span className="px-3 py-1.5 bg-[#3a3027] text-[#dda15e] rounded border border-[#6b5b4e] flex items-center space-x-1 shadow-sm">
              <History className="w-3.5 h-3.5" />
              <span>{history.length} gerados</span>
            </span>
          )}
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-6 space-y-6">
        
        {/* Indicador de Etapas (Workflow) */}
        <div className="bg-[#1c1815] p-3 rounded-xl border border-[#332a22] text-xs font-mono">
          <div className="flex sm:hidden items-center justify-between px-2 py-1">
            <span className="text-[#a3b18a]">Etapa atual:</span>
            <span className="text-[#e9edc9] font-bold">
              {step === 'upload' && '1. Enviar Mod'}
              {step === 'analysis' && '2. Nome, Objetivo & Bebês'}
              {step === 'compatibility' && '3. Compatibilidade'}
              {step === 'processing' && '4. Adaptar Código'}
              {step === 'result' && '5. Compilar & Baixar'}
            </span>
          </div>

          <div className="hidden sm:grid grid-cols-4 gap-2">
            <div className={`p-2.5 rounded-lg flex items-center space-x-2 justify-center text-center ${step === 'upload' ? 'bg-[#3a5a25] text-white font-bold' : 'text-[#a3b18a]'}`}>
              <span>1. Enviar Mod</span>
            </div>
            <div className={`p-2.5 rounded-lg flex items-center space-x-2 justify-center text-center ${step === 'analysis' || step === 'compatibility' ? 'bg-[#3a5a25] text-white font-bold' : 'text-[#a3b18a]'}`}>
              <span>2. Nome, Objetivo & Bebês</span>
            </div>
            <div className={`p-2.5 rounded-lg flex items-center space-x-2 justify-center text-center ${step === 'processing' ? 'bg-[#3a5a25] text-white font-bold' : 'text-[#a3b18a]'}`}>
              <span>3. Adaptar Código</span>
            </div>
            <div className={`p-2.5 rounded-lg flex items-center space-x-2 justify-center text-center ${step === 'result' ? 'bg-[#3a5a25] text-white font-bold' : 'text-[#a3b18a]'}`}>
              <span>4. Baixar Projeto</span>
            </div>
          </div>
        </div>

        {/* ETAPA 1: UPLOAD E IDENTIFICAR */}
        {step === 'upload' && (
          <div className="space-y-6">
            <div className="bg-[#1c1815] border-2 border-[#332a22] rounded-2xl p-6 sm:p-8 shadow-xl space-y-6">
              <div className="text-center space-y-2">
                <h2 className="text-xl sm:text-2xl font-bold text-[#e9edc9] font-mono">Envie o mod .jar ou .zip de versão recente</h2>
                <p className="text-xs sm:text-sm text-[#a3b18a] max-w-xl mx-auto">
                  O sistema irá descompactar o arquivo com segurança no servidor, extrair os metadados e preparar a migração para o Minecraft 1.12.2 Forge.
                </p>
              </div>

              {/* Área de Drag & Drop */}
              <div 
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleFileDrop}
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-[#558237]/50 hover:border-[#558237] bg-[#151210] hover:bg-[#1a1613] rounded-2xl p-6 sm:p-10 text-center cursor-pointer transition-all space-y-4 group"
              >
                <input 
                  type="file" 
                  ref={fileInputRef} 
                  onChange={handleFileSelect} 
                  accept=".jar,.zip" 
                  className="hidden" 
                />
                <div className="w-16 h-16 rounded-2xl bg-[#283618] border border-[#606c38] flex items-center justify-center mx-auto group-hover:scale-105 transition-transform">
                  <Upload className="w-8 h-8 text-[#d8f3dc]" />
                </div>
                <div>
                  {selectedFile ? (
                    <div className="space-y-1">
                      <p className="text-sm sm:text-base font-bold text-[#e9edc9] break-all">{selectedFile.name}</p>
                      <p className="text-xs text-[#a3b18a]">{(selectedFile.size / 1024 / 1024).toFixed(2)} MB • Pronto para upload</p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-sm font-bold text-[#e9edc9]">Arraste e solte seu arquivo .jar ou .zip aqui</p>
                      <p className="text-xs text-[#a3b18a]">ou clique para selecionar no computador (Até 100 MB)</p>
                    </div>
                  )}
                </div>
              </div>

              {uploadError && (
                <div className="p-4 bg-red-950/40 border border-red-800 rounded-xl text-red-300 text-sm flex items-center space-x-2">
                  <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
                  <span>{uploadError}</span>
                </div>
              )}

              {isUploading && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-mono text-[#a3b18a]">
                    <span>{uploadStatusText || 'Enviando...'}</span>
                    <span className="text-emerald-400 font-bold">{uploadProgress}%</span>
                  </div>
                  <div className="w-full h-2.5 bg-[#151210] rounded-full border border-[#332a22] overflow-hidden">
                    <div
                      className="h-full bg-[#558237] transition-all duration-200"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  onClick={handleUploadAndAnalyze}
                  disabled={!selectedFile || isUploading}
                  className="w-full sm:w-auto px-8 py-3.5 bg-[#3a5a25] hover:bg-[#4a6b35] text-white font-bold font-mono rounded-xl shadow-lg border border-[#558237] transition-all disabled:opacity-50 flex items-center justify-center space-x-2"
                >
                  {isUploading ? (
                    <>
                      <RefreshCw className="w-5 h-5 animate-spin" />
                      <span>{uploadStatusText || 'Enviando e Lendo Mobs...'}</span>
                    </>
                  ) : (
                    <>
                      <span>Analisar Mod & Mobs</span>
                      <ArrowRight className="w-5 h-5" />
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ETAPA 1.2: NOME OBRIGATÓRIO, OBJETIVO & TRAVA DE FASE DE BEBÊ */}
        {step === 'analysis' && metadata && (
          <div className="space-y-6">
            <div className="bg-[#1c1815] border-2 border-[#332a22] rounded-2xl p-6 sm:p-8 shadow-xl space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between border-b border-[#332a22] pb-4 gap-3">
                <div className="min-w-0 flex-1">
                  <label className="block text-xs font-bold text-emerald-400 uppercase font-mono mb-1">
                    Nome do Mod (Obrigatório):
                  </label>
                  <input 
                    type="text"
                    required
                    value={metadata.modName}
                    onChange={(e) => setMetadata({ ...metadata, modName: e.target.value })}
                    placeholder="Digite o novo nome do mod..."
                    className="w-full bg-[#151210] border-2 border-[#558237] rounded-xl px-4 py-2.5 text-base text-white font-bold font-mono focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <span className="px-3 py-1 bg-[#3a5a25]/30 text-[#d8f3dc] rounded-full border border-[#558237] text-xs font-mono self-start sm:self-auto mt-2 sm:mt-0">
                  Origem: {metadata.sourceMinecraftVersion} ({metadata.loader})
                </span>
              </div>

              {metadata.originalIsForge1122 ? (
                <div className="p-4 rounded-xl bg-[#283618]/50 border border-[#558237] flex items-start space-x-3">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="text-xs text-[#d8f3dc] leading-relaxed">
                    <span className="font-bold font-mono text-emerald-400">Mod Forge 1.12.2 detectado:</span>{' '}
                    o sistema vai preservar o <span className="font-mono">.jar</span> original junto (mantendo todos os mobs, blocos, itens e <strong>ovos de spawn na aba Diversos</strong>) e adicionar as regras de aldeões bebês, interações personalizadas e comando <span className="font-mono font-bold">/baby</span>.
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#151210] border border-[#558237]/60 flex items-start space-x-3">
                  <Sparkles className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="text-xs text-[#d8f3dc] leading-relaxed">
                    <span className="font-bold font-mono text-emerald-400">Mobs e Ovos de Spawn na aba Diversos:</span>{' '}
                    todos os mobs personalizados ativos na lista abaixo serão registrados no Forge 1.12.2 com <span className="font-mono">EntityRegistry.registerModEntity</span> para que apareçam com seus <strong>ovos de invocação na aba Diversos (Criativo)</strong>.
                  </div>
                </div>
              )}

              {metadata.isModpack && (
                <div className="p-4 rounded-xl bg-amber-950/30 border border-amber-600/60 flex items-start space-x-3">
                  <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                  <div className="text-xs text-amber-100 leading-relaxed space-y-1">
                    <p className="font-bold font-mono text-amber-300">
                      Este .zip é um Modpack CurseForge ({metadata.modpackModCount || 0} mods listados)
                    </p>
                    <p>
                      Modpacks CurseForge geralmente trazem apenas configurações e a lista de links — não incluem os arquivos <span className="font-mono">.jar</span> reais dos mods dentro ({metadata.nestedJarCount || 0} encontrados). Você pode continuar para gerar o projeto base Forge 1.12.2 e adicionar os mobs personalizados manualmente abaixo, ou enviar o <span className="font-mono">.jar</span> de um mod específico.
                    </p>
                  </div>
                </div>
              )}

              {/* SELEÇÃO DO OBJETIVO (UM IGNORA A AÇÃO DO OUTRO) */}
              <div className="bg-[#151210] p-6 rounded-xl border border-[#332a22] space-y-4">
                <div className="space-y-1">
                  <h3 className="text-sm font-bold text-[#e9edc9] font-mono flex items-center space-x-2">
                    <Sparkles className="w-4 h-4 text-emerald-400" />
                    <span>Você deseja alterar apenas a versão de compatibilidade ou os comportamentos dos mobs?</span>
                  </h3>
                  <p className="text-xs text-[#a3b18a]">
                    Ao escolher uma opção, a outra ação é totalmente ignorada para focar apenas no que você selecionou.
                  </p>
                </div>
                
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div 
                    onClick={() => setActionType('backport')}
                    className={`p-4 rounded-xl border cursor-pointer transition-all flex flex-col justify-between ${
                      actionType === 'backport'
                        ? 'bg-[#3a5a25]/25 border-emerald-500 shadow-md'
                        : 'bg-[#1c1815] border-[#332a22] hover:border-[#558237]'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <Wrench className="w-5 h-5 text-emerald-400" />
                        <input type="radio" checked={actionType === 'backport'} onChange={() => setActionType('backport')} className="accent-emerald-600" />
                      </div>
                      <h4 className="font-bold text-sm text-[#e9edc9]">1. Alterar Apenas a Versão de Compatibilidade (1.12.2 Forge)</h4>
                      <p className="text-xs text-[#a3b18a] mt-1">
                        Adapta o mod, entidades, ovos de spawn (aba Diversos) e assets para Minecraft 1.12.2 Forge e Java 8. <strong>Ignora</strong> alterações de comportamento dos mobs e aldeões bebês.
                      </p>
                    </div>
                  </div>

                  <div 
                    onClick={() => setActionType('villager_and_baby')}
                    className={`p-4 rounded-xl border cursor-pointer transition-all flex flex-col justify-between ${
                      actionType === 'villager_and_baby'
                        ? 'bg-[#3a5a25]/25 border-emerald-500 shadow-md'
                        : 'bg-[#1c1815] border-[#332a22] hover:border-[#558237]'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center space-x-2">
                          <Users className="w-5 h-5 text-emerald-400" />
                          <Baby className="w-5 h-5 text-emerald-400" />
                        </div>
                        <input type="radio" checked={actionType === 'villager_and_baby'} onChange={() => setActionType('villager_and_baby')} className="accent-emerald-600" />
                      </div>
                      <h4 className="font-bold text-sm text-[#e9edc9]">2. Alterar Apenas Comportamentos dos Mobs &amp; Aldeões Bebês</h4>
                      <p className="text-xs text-[#a3b18a] mt-1">
                        Desativa interação com o jogador, redireciona mobs para aldeões bebês, trava fase bebê (2–4 semanas) e ativa <span className="font-mono">/baby</span>. <strong>Ignora</strong> conversão de versão do mod.
                      </p>
                    </div>
                  </div>
                </div>

                {actionType === 'backport' ? (
                  <div className="pt-4 border-t border-[#332a22] space-y-4">
                    <div className="p-4 rounded-xl bg-[#1c1815] border border-emerald-600/50 space-y-2">
                      <div className="text-xs font-bold font-mono text-emerald-400">
                        Modo Versão de Compatibilidade (1.12.2 Forge) ativo
                      </div>
                      <p className="text-xs text-[#d8f3dc] leading-relaxed">
                        As opções de comportamento dos mobs, desativação de interação com o jogador, trava de fase bebê e comando <span className="font-mono">/baby</span> serão <strong>ignoradas</strong>. O projeto será gerado focado exclusivamente na compatibilidade com Minecraft 1.12.2 Forge (Java 8), preservando as entidades, ovos de spawn na aba Diversos e assets do mod.
                      </p>
                    </div>

                    {!metadata.originalIsForge1122 && selectedMobs.some(m => m.type === 'custom') && (
                      <div className="bg-[#1c1815] border border-[#332a22] rounded-xl p-4 space-y-2">
                        <div className="text-xs font-bold font-mono text-[#e9edc9]">
                          Mobs detectados para portar com Ovos de Spawn na aba Diversos (comportamento original preservado):
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {selectedMobs.filter(m => m.type === 'custom').map((mob) => (
                            <button
                              key={mob.id}
                              type="button"
                              onClick={() => toggleMobEnabled(mob.id)}
                              className={`px-3 py-1.5 rounded-lg border text-xs font-mono flex items-center space-x-1.5 ${
                                mob.enabled
                                  ? 'bg-[#283618] border-[#558237] text-[#d8f3dc]'
                                  : 'bg-[#151210] border-[#332a22] text-[#a3b18a] opacity-60'
                              }`}
                            >
                              {mob.enabled ? <CheckSquare className="w-3.5 h-3.5 text-emerald-400" /> : <Square className="w-3.5 h-3.5" />}
                              <span>{mob.name}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                <div className="pt-4 border-t border-[#332a22]">
                  <div className="p-3.5 rounded-xl bg-[#1c1815] border border-emerald-600/50 text-xs text-[#d8f3dc] leading-relaxed">
                    <span className="font-bold font-mono text-emerald-400">Modo Comportamentos dos Mobs ativo:</span>{' '}
                    a conversão/reescrita de versão do mod original será <strong>ignorada</strong>. O foco será aplicar apenas as regras de interação abaixo, trava de aldeões bebês e comando <span className="font-mono">/baby</span>.
                  </div>
                </div>

                {/* CONFIGURAÇÃO DE TRAVA DE FASE DE BEBÊ (2 A 4 SEMANAS) */}
                <div className="pt-4 border-t border-[#332a22] space-y-4">
                  <h4 className="text-xs font-bold text-[#e9edc9] font-mono uppercase flex items-center space-x-2">
                    <Clock className="w-4 h-4 text-emerald-400" />
                    <span>Configuração de Trava da Fase de Bebê / Criança:</span>
                  </h4>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div 
                      onClick={() => setLockBabyStage(!lockBabyStage)}
                      className={`p-3.5 rounded-xl border cursor-pointer flex items-center justify-between transition-all ${
                        lockBabyStage 
                          ? 'bg-[#3a5a25]/30 border-emerald-500 text-white' 
                          : 'bg-[#1c1815] border-[#332a22] text-[#a3b18a]'
                      }`}
                    >
                      <div className="flex items-center space-x-2">
                        <Baby className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="text-xs font-semibold">Travar fase de Bebê / Criança dos Aldeões</span>
                      </div>
                      {lockBabyStage ? <CheckSquare className="w-4 h-4 text-emerald-400 shrink-0" /> : <Square className="w-4 h-4 text-slate-500 shrink-0" />}
                    </div>

                    {lockBabyStage && (
                      <div className="bg-[#1c1815] p-3.5 rounded-xl border border-[#332a22] flex items-center justify-between">
                        <span className="text-xs text-[#a3b18a]">Duração da trava:</span>
                        <select 
                          value={lockWeeks}
                          onChange={(e) => setLockWeeks(Number(e.target.value))}
                          className="bg-[#283618] text-white text-xs font-mono px-3 py-1.5 rounded-lg border border-[#558237] focus:outline-none"
                        >
                          <option value={2}>2 Semanas (14 Dias)</option>
                          <option value={3}>3 Semanas (21 Dias)</option>
                          <option value={4}>4 Semanas (28 Dias)</option>
                        </select>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                    <div 
                      onClick={() => setDisableModMobsPlayerInteraction(!disableModMobsPlayerInteraction)}
                      className={`p-3.5 rounded-xl border cursor-pointer flex items-center justify-between transition-all ${
                        disableModMobsPlayerInteraction 
                          ? 'bg-[#3a5a25]/30 border-emerald-500 text-white' 
                          : 'bg-[#1c1815] border-[#332a22] text-[#a3b18a]'
                      }`}
                    >
                      <div className="flex items-center space-x-2">
                        <UserX className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="text-xs font-semibold">Desativar interação do Jogador em TODOS os mobs exclusivos do mod</span>
                      </div>
                      {disableModMobsPlayerInteraction ? <CheckSquare className="w-4 h-4 text-emerald-400 shrink-0" /> : <Square className="w-4 h-4 text-slate-500 shrink-0" />}
                    </div>

                    <div 
                      onClick={() => setDisablePlayerInteraction(!disablePlayerInteraction)}
                      className={`p-3.5 rounded-xl border cursor-pointer flex items-center justify-between transition-all ${
                        disablePlayerInteraction 
                          ? 'bg-[#3a5a25]/30 border-emerald-500 text-white' 
                          : 'bg-[#1c1815] border-[#332a22] text-[#a3b18a]'
                      }`}
                    >
                      <div className="flex items-center space-x-2">
                        <UserX className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="text-xs font-semibold">Desativar interação com o Jogador (Geral)</span>
                      </div>
                      {disablePlayerInteraction ? <CheckSquare className="w-4 h-4 text-emerald-400 shrink-0" /> : <Square className="w-4 h-4 text-slate-500 shrink-0" />}
                    </div>

                    <div 
                      onClick={() => setTransferToBabyVillagers(!transferToBabyVillagers)}
                      className={`sm:col-span-2 p-3.5 rounded-xl border cursor-pointer flex items-center justify-between transition-all ${
                        transferToBabyVillagers 
                          ? 'bg-[#3a5a25]/30 border-emerald-500 text-white' 
                          : 'bg-[#1c1815] border-[#332a22] text-[#a3b18a]'
                      }`}
                    >
                      <div className="flex items-center space-x-2">
                        <Users className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span className="text-xs font-semibold">Colocar Aldeões Bebês no lugar do Jogador</span>
                      </div>
                      {transferToBabyVillagers ? <CheckSquare className="w-4 h-4 text-emerald-400 shrink-0" /> : <Square className="w-4 h-4 text-slate-500 shrink-0" />}
                    </div>
                  </div>

                  {/* Aviso claro do comando /baby no chat do jogo */}
                  <div className="p-3.5 rounded-xl bg-[#1c1815] border border-[#558237]/60 flex items-start space-x-3">
                    <MessageSquare className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                    <div className="text-xs text-[#d8f3dc] leading-relaxed">
                      <span className="font-bold font-mono text-emerald-400">Comando /baby no chat do jogo:</span>{' '}
                      já incluído no código Forge 1.12.2! Quando estiver jogando no Minecraft, aperte <span className="font-mono font-bold">T</span> para abrir o chat do jogo e digite <span className="font-mono font-bold text-emerald-300">/baby</span> para transformar todos os aldeões adultos carregados em bebês{lockBabyStage ? ` (travados por ${lockWeeks} semanas).` : '.'}
                    </div>
                  </div>
                </div>

                {/* SELEÇÃO E REGRAS PARA MOBS PADRÃO E PERSONALIZADOS */}
                <div className="pt-4 border-t border-[#332a22] space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <h4 className="text-xs font-bold text-[#e9edc9] font-mono uppercase">
                      Mobs do Mod e Padrão (Ative, Desative ou Mude a Interação):
                    </h4>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedMobs.some(m => m.type === 'custom') && (
                        <>
                          <button
                            type="button"
                            onClick={() => applyInteractionToAllCustomMobs('ignore_player')}
                            className="px-2.5 py-1 bg-[#283618] hover:bg-[#334420] text-[#d8f3dc] text-[11px] font-mono rounded-lg border border-[#558237]"
                          >
                            Todos do Mod: Ignorar Jogador
                          </button>
                          <button
                            type="button"
                            onClick={() => applyInteractionToAllCustomMobs('target_baby_villagers')}
                            className="px-2.5 py-1 bg-[#283618] hover:bg-[#334420] text-[#d8f3dc] text-[11px] font-mono rounded-lg border border-[#558237]"
                          >
                            Todos do Mod: Focar Bebês
                          </button>
                        </>
                      )}
                      <span className="text-[11px] text-[#a3b18a]">
                        {selectedMobs.filter(m => m.enabled).length} de {selectedMobs.length} ativos
                      </span>
                    </div>
                  </div>

                  {/* Adicionar mob personalizado manualmente */}
                  <div className="bg-[#1c1815] border border-[#332a22] rounded-xl p-3 space-y-2">
                    <div className="text-[11px] font-mono text-emerald-400 font-bold">
                      + Incluir Mob Personalizado do Mod (se não aparecer na lista):
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={newMobName}
                        onChange={(e) => setNewMobName(e.target.value)}
                        placeholder="Nome do mob (ex: Velociraptor)"
                        className="flex-1 bg-[#151210] border border-[#332a22] rounded-lg px-3 py-2 text-xs text-[#e9edc9] focus:outline-none focus:border-emerald-500"
                      />
                      <input
                        type="text"
                        value={newMobId}
                        onChange={(e) => setNewMobId(e.target.value)}
                        placeholder="ID ou Classe (ex: raptor)"
                        className="flex-1 bg-[#151210] border border-[#332a22] rounded-lg px-3 py-2 text-xs font-mono text-[#e9edc9] focus:outline-none focus:border-emerald-500"
                      />
                      <button
                        type="button"
                        onClick={handleAddCustomMob}
                        className="px-4 py-2 bg-[#3a5a25] hover:bg-[#4a6b35] text-white text-xs font-bold font-mono rounded-lg border border-[#558237] flex items-center justify-center space-x-1.5 shrink-0"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Adicionar</span>
                      </button>
                    </div>
                  </div>

                  {/* Lista de mobs com seletor de interação por mob */}
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {selectedMobs.map((mob) => (
                      <div
                        key={mob.id}
                        className={`p-3 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 transition-all ${
                          mob.enabled
                            ? 'bg-[#283618]/60 border-[#558237] text-white'
                            : 'bg-[#1c1815] border-[#332a22] text-[#a3b18a] opacity-75'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleMobEnabled(mob.id)}
                          className="flex items-center space-x-2 text-left min-w-0 flex-1"
                        >
                          {mob.enabled ? (
                            <CheckSquare className="w-4 h-4 text-emerald-400 shrink-0" />
                          ) : (
                            <Square className="w-4 h-4 text-slate-500 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center space-x-2 flex-wrap">
                              <span className="text-xs font-bold truncate">{mob.name}</span>
                              <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                                mob.type === 'custom'
                                  ? 'bg-[#3a3027] text-[#dda15e] border-[#8b6f47]'
                                  : 'bg-[#151210] text-[#a3b18a] border-[#332a22]'
                              }`}>
                                {mob.type === 'custom' ? 'Personalizado' : 'Padrão'}
                              </span>
                            </div>
                            <div className="text-[10px] font-mono text-[#a3b18a] truncate">ID: {mob.id}</div>
                          </div>
                        </button>

                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            value={mob.interaction || 'default'}
                            onChange={(e) => updateMobInteraction(mob.id, e.target.value as MobItem['interaction'])}
                            className="bg-[#151210] text-[#e9edc9] text-[11px] font-mono px-2.5 py-1.5 rounded-lg border border-[#558237]/70 focus:outline-none focus:border-emerald-400"
                          >
                            <option value="default">Interação padrão</option>
                            <option value="ignore_player">Ignorar jogador</option>
                            <option value="target_baby_villagers">Focar em aldeões bebês</option>
                            <option value="disable_all">Desativar interação/ataque</option>
                          </select>
                          {mob.type === 'custom' && (
                            <button
                              type="button"
                              onClick={() => handleRemoveCustomMob(mob.id)}
                              className="p-1.5 text-red-400 hover:bg-red-950/50 rounded-lg border border-red-900/40"
                              title="Remover mob personalizado"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
                  </>
                )}

                <div className="pt-2">
                  <label className="block text-xs font-semibold text-[#a3b18a] mb-1">Instruções Personalizadas Adicionais (Opcional)</label>
                  <input 
                    type="text"
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder="Ex: Aldeões bebês ficam travados na fase infanto-juvenil por 3 semanas..."
                    className="w-full bg-[#1c1815] border border-[#332a22] rounded-xl px-4 py-2.5 text-xs text-[#e9edc9] focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>

              <div className="flex flex-col sm:flex-row justify-between pt-4 gap-3">
                <button
                  onClick={() => setStep('upload')}
                  className="w-full sm:w-auto px-6 py-2.5 bg-[#283618] hover:bg-[#334420] text-[#ccd5ae] text-sm font-bold font-mono rounded-xl border border-[#606c38] transition-all"
                >
                  Voltar
                </button>
                <button
                  onClick={handleFetchCompatibility}
                  disabled={isLoadingReport}
                  className="w-full sm:w-auto px-8 py-3.5 bg-[#3a5a25] hover:bg-[#4a6b35] text-white font-bold font-mono rounded-xl shadow-lg border border-[#558237] transition-all flex items-center justify-center space-x-2"
                >
                  {isLoadingReport ? (
                    <>
                      <RefreshCw className="w-5 h-5 animate-spin" />
                      <span>Gerando Relatório...</span>
                    </>
                  ) : (
                    <>
                      <span>Ver Relatório de Compatibilidade</span>
                      <ArrowRight className="w-5 h-5" />
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ETAPA 2: RELATÓRIO DE COMPATIBILIDADE */}
        {step === 'compatibility' && report && (
          <div className="space-y-6">
            <div className="bg-[#1c1815] border-2 border-[#332a22] rounded-2xl p-6 sm:p-8 shadow-xl space-y-6">
              <div className="border-b border-[#332a22] pb-4">
                <h2 className="text-xl sm:text-2xl font-bold text-[#e9edc9] font-mono">Relatório de Compatibilidade (Minecraft 1.12.2 Forge)</h2>
                <p className="text-xs text-[#a3b18a]">
                  Mod: <span className="text-emerald-400 font-bold">{metadata?.modName}</span> • Foco: <span className="text-emerald-400 font-bold">{actionType === 'backport' ? 'Apenas Versão de Compatibilidade (1.12.2 Forge)' : 'Apenas Comportamentos dos Mobs & Aldeões Bebês'}</span>
                  {actionType === 'villager_and_baby' && lockBabyStage && ` • Trava de Bebê por ${lockWeeks} semanas`}
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {/* Verde */}
                <div className="bg-[#151210] border border-emerald-900/50 rounded-xl p-5 space-y-3">
                  <div className="flex items-center space-x-2 text-emerald-400 font-bold font-mono">
                    <CheckCircle2 className="w-5 h-5" />
                    <span>Funciona Igual ({report.green.length})</span>
                  </div>
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {report.green.map((item, idx) => (
                      <div key={idx} className="p-3 bg-[#1c1815] rounded-lg border border-emerald-950">
                        <div className="text-xs font-bold text-[#e9edc9]">{item.title}</div>
                        <div className="text-[11px] text-[#a3b18a] mt-0.5">{item.description}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Amarelo */}
                <div className="bg-[#151210] border border-amber-900/50 rounded-xl p-5 space-y-3">
                  <div className="flex items-center space-x-2 text-amber-400 font-bold font-mono">
                    <AlertTriangle className="w-5 h-5" />
                    <span>Precisa Reescrever ({report.yellow.length})</span>
                  </div>
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {report.yellow.map((item, idx) => (
                      <div key={idx} className="p-3 bg-[#1c1815] rounded-lg border border-amber-950">
                        <div className="text-xs font-bold text-[#e9edc9]">{item.title}</div>
                        <div className="text-[11px] text-[#a3b18a] mt-0.5">{item.description}</div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Vermelho */}
                <div className="bg-[#151210] border border-red-900/50 rounded-xl p-5 space-y-3">
                  <div className="flex items-center space-x-2 text-red-400 font-bold font-mono">
                    <XCircle className="w-5 h-5" />
                    <span>Será Cortado ({report.red.length})</span>
                  </div>
                  <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
                    {report.red.map((item, idx) => (
                      <div key={idx} className="p-3 bg-[#1c1815] rounded-lg border border-red-950">
                        <div className="text-xs font-bold text-[#e9edc9]">{item.title}</div>
                        <div className="text-[11px] text-[#a3b18a] mt-0.5">{item.description}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row justify-between pt-4 border-t border-[#332a22] gap-3">
                <button
                  onClick={() => setStep('analysis')}
                  className="w-full sm:w-auto px-6 py-2.5 bg-[#283618] hover:bg-[#334420] text-[#ccd5ae] text-sm font-bold font-mono rounded-xl border border-[#606c38] transition-all"
                >
                  Voltar
                </button>
                <button
                  onClick={handleStartProcessing}
                  className="w-full sm:w-auto px-8 py-3.5 bg-[#3a5a25] hover:bg-[#4a6b35] text-white font-bold font-mono rounded-xl shadow-lg border border-[#558237] transition-all flex items-center justify-center space-x-2"
                >
                  <Play className="w-5 h-5" />
                  <span>Confirmar e Adaptar Código</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ETAPA 3 & 4: PROCESSAMENTO E LOGS AO VIVO */}
        {step === 'processing' && (
          <div className="space-y-6">
            <div className="bg-[#1c1815] border-2 border-[#332a22] rounded-2xl p-6 sm:p-8 shadow-xl space-y-6">
              <div className="flex items-center justify-between border-b border-[#332a22] pb-4">
                <div className="flex items-center space-x-3">
                  <RefreshCw className="w-6 h-6 text-emerald-400 animate-spin shrink-0" />
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold text-[#e9edc9] font-mono">Gerando Projeto Forge 1.12.2</h2>
                    <p className="text-xs text-[#a3b18a]">
                      Mod: {metadata?.modName} • {actionType === 'backport' ? 'Aplicando apenas compatibilidade 1.12.2...' : 'Aplicando apenas comportamentos dos mobs e /baby...'}
                    </p>
                  </div>
                </div>
              </div>

              <div className="bg-[#151210] border border-[#332a22] rounded-xl p-4 h-80 overflow-y-auto font-mono text-xs text-[#a3b18a] space-y-2">
                {logs.map((log, idx) => (
                  <div key={idx} className="flex items-start space-x-2">
                    <span className="text-[#3a5a25]">#</span>
                    <span className={log.includes('ERRO') ? 'text-red-400 font-bold' : log.includes('sucesso') ? 'text-emerald-400 font-bold' : 'text-[#d8f3dc]'}>
                      {log}
                    </span>
                  </div>
                ))}
                {isProcessing && (
                  <div className="flex items-center space-x-2 text-emerald-400 animate-pulse pt-2">
                    <span>Preparando pacote-fonte Forge 1.12.2 (.zip)...</span>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ETAPA 4: RESULTADO E DOWNLOAD */}
        {step === 'result' && processResult && (
          <div className="space-y-6">
            <div className="bg-[#1c1815] border-2 border-[#332a22] rounded-2xl p-6 sm:p-8 shadow-xl space-y-6">
              <div className="text-center space-y-2">
                <div className="w-20 h-20 rounded-2xl bg-[#3a5a25] border-2 border-[#558237] flex items-center justify-center mx-auto shadow-xl">
                  <CheckCircle2 className="w-10 h-10 text-[#d8f3dc]" />
                </div>
                <h2 className="text-xl sm:text-2xl font-bold text-[#e9edc9] font-mono">
                  Projeto "{metadata?.modName}" Gerado para Forge 1.12.2!
                </h2>
                <p className="text-sm text-[#a3b18a] max-w-2xl mx-auto">
                  {processResult.compilationNote || 'Projeto-fonte pronto com comando /baby no chat do jogo, trava de bebê e build.gradle.'}
                </p>
              </div>

              {/* Kit completo pronto para gerar .jar */}
              {!processResult.compiled && (
                <div className="p-4 sm:p-5 rounded-xl bg-[#151210] border border-[#558237] text-xs sm:text-sm space-y-3">
                  <div className="flex items-start space-x-3">
                    <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <div className="font-bold font-mono text-emerald-400">
                        Tudo pronto no .zip para gerar o seu .jar (2 jeitos fáceis):
                      </div>
                      <p className="text-[#a3b18a] text-xs">
                        Este aplicativo não envia direto para a sua conta do GitHub sozinho, mas o <span className="font-mono">.zip</span> já vem pronto. Se o GitHub não deixar você enviar a pasta oculta <span className="font-mono">.github/</span>, envie <strong>só o arquivo .zip inteiro</strong> e cole o workflow abaixo:
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    <div className="p-3 rounded-lg bg-[#1c1815] border border-[#332a22] space-y-2">
                      <div className="font-bold font-mono text-[#e9edc9] text-xs">1. Pelo Celular ou PC (GitHub Actions sem pasta oculta)</div>
                      <ol className="text-[11px] text-[#a3b18a] leading-relaxed list-decimal list-inside space-y-1">
                        <li>Crie um repositório novo em <span className="font-mono text-emerald-300">github.com/new</span>.</li>
                        <li>Clique em <strong>uploading an existing file</strong> e envie <strong>apenas o arquivo .zip baixado</strong> (não precisa extrair!).</li>
                        <li>Vá na aba <strong>Actions</strong> → <strong>set up a workflow yourself</strong>, cole o código do botão abaixo e clique em <strong>Commit changes</strong>.</li>
                        <li>Quando terminar, baixe o <span className="font-mono">.jar</span> direto na aba <strong>Releases</strong> do repositório (ou em <strong>Actions → Artifacts</strong>: o GitHub sempre coloca dentro de um <span className="font-mono">...-jar.zip</span>, basta extrair para pegar o <span className="font-mono">.jar</span> de dentro).</li>
                      </ol>
                      {processResult.githubWorkflowYml && (
                        <button
                          type="button"
                          onClick={handleCopyWorkflow}
                          className="w-full sm:w-auto px-3 py-2 bg-[#283618] hover:bg-[#334420] text-[#d8f3dc] text-xs font-mono font-bold rounded-lg border border-[#558237] flex items-center justify-center space-x-1.5"
                        >
                          {copiedWorkflow ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedWorkflow ? 'Workflow Copiado! Cole no GitHub Actions' : 'Copiar Workflow (build.yml) para GitHub'}</span>
                        </button>
                      )}
                    </div>
                    <div className="p-3 rounded-lg bg-[#1c1815] border border-[#332a22] space-y-1">
                      <div className="font-bold font-mono text-[#e9edc9] text-xs">2. Com 1 Clique no PC (Windows / Linux)</div>
                      <p className="text-[11px] text-[#a3b18a] leading-relaxed">
                        Com Java 8 instalado, extraia o <span className="font-mono">.zip</span> e dê duplo clique em <span className="font-mono text-emerald-300">COMPILAR_MOD.bat</span> (Windows) ou rode <span className="font-mono text-emerald-300">./compilar_mod.sh</span> (Linux/macOS). Ele baixa o Gradle 4.10.3 e gera o <span className="font-mono">.jar</span> em <span className="font-mono">build/libs/</span>.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1 text-[10px] font-mono text-[#ccd5ae]">
                    <span className="px-2 py-1 rounded bg-[#283618] border border-[#558237]">build.gradle (ForgeGradle 2.3)</span>
                    <span className="px-2 py-1 rounded bg-[#283618] border border-[#558237]">.github/workflows/build.yml</span>
                    <span className="px-2 py-1 rounded bg-[#283618] border border-[#558237]">COPIAR_PARA_GITHUB_ACTIONS.yml</span>
                    <span className="px-2 py-1 rounded bg-[#283618] border border-[#558237]">COMPILAR_MOD.bat</span>
                    <span className="px-2 py-1 rounded bg-[#283618] border border-[#558237]">compilar_mod.sh</span>
                    <span className="px-2 py-1 rounded bg-[#283618] border border-[#558237]">mcmod.info + Java 8</span>
                  </div>
                </div>
              )}

              {/* Banner específico do modo escolhido no resultado */}
              {(processResult.actionType || actionType) === 'backport' ? (
                <div className="p-4 rounded-xl bg-[#151210] border border-[#558237]/60 flex items-start space-x-3">
                  <Wrench className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="text-xs sm:text-sm text-[#d8f3dc] space-y-1">
                    <div className="font-bold font-mono text-emerald-400">Compatibilidade Minecraft 1.12.2 Forge aplicada:</div>
                    <p>
                      Apenas a compatibilidade de versão (entidades, ovos de spawn na aba Diversos e assets) foi gerada. As alterações de comportamento dos mobs e aldeões bebês foram ignoradas.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="p-4 rounded-xl bg-[#151210] border border-[#558237]/60 flex items-start space-x-3">
                  <MessageSquare className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                  <div className="text-xs sm:text-sm text-[#d8f3dc] space-y-1">
                    <div className="font-bold font-mono text-emerald-400">Como usar o comando /baby dentro do Minecraft:</div>
                    <p>
                      Com o mod compilado e instalado na pasta <span className="font-mono">mods</span> do Minecraft 1.12.2 Forge, entre no mundo, aperte <span className="font-mono font-bold">T</span> para abrir o <strong>chat do jogo</strong> e digite <span className="font-mono font-bold text-emerald-300">/baby</span>. Todos os aldeões adultos carregados viram bebês{lockBabyStage ? ` e ficam travados nessa fase por ${lockWeeks} semanas.` : '.'}
                    </p>
                  </div>
                </div>
              )}

              {/* Aviso e downloads especiais quando o projeto passa de 25 MB (limite web do GitHub) */}
              {((processResult.splitParts && processResult.splitParts.length > 0) || processResult.lightAddonZipUrl) && (
                <div className="p-4 sm:p-5 rounded-xl bg-amber-950/30 border border-amber-600/60 text-left space-y-3">
                  <div className="font-bold font-mono text-amber-300 text-xs sm:text-sm">
                    Seu mod passou de 25 MB? O site do GitHub bloqueia 1 arquivo acima de 25 MB — use uma destas opções:
                  </div>

                  {processResult.lightAddonZipUrl && (
                    <div className="p-3 rounded-lg bg-[#151210] border border-[#558237] space-y-2">
                      <div className="text-xs font-bold font-mono text-emerald-400">
                        Opção Mais Rápida (para mods que já são 1.12.2): Addon Leve ({processResult.lightAddonZipSize ? `${Math.max(1, Math.round(processResult.lightAddonZipSize / 1024))} KB` : '< 1 MB'})
                      </div>
                      <p className="text-[11px] text-[#d8f3dc] leading-relaxed">
                        Em vez de subir o mod gigante inteiro no GitHub, baixe este <strong>Addon Leve</strong> (menos de 1 MB), envie para o GitHub Actions gerar o <span className="font-mono">.jar</span> e coloque os <strong>dois arquivos</strong> (o <span className="font-mono">.jar</span> original + o <span className="font-mono">.jar</span> do addon) juntos na pasta <span className="font-mono">mods/</span> do Minecraft!
                      </p>
                      <a
                        href={processResult.lightAddonZipUrl}
                        className="inline-flex items-center space-x-2 px-4 py-2.5 bg-[#3a5a25] hover:bg-[#4a6b35] text-white font-bold font-mono text-xs rounded-lg border border-[#558237]"
                      >
                        <Download className="w-4 h-4 shrink-0" />
                        <span>BAIXAR ADDON LEVE P/ GITHUB (&lt; 1 MB)</span>
                      </a>
                    </div>
                  )}

                  {processResult.splitParts && processResult.splitParts.length > 0 && (
                    <div className="p-3 rounded-lg bg-[#151210] border border-amber-700/50 space-y-2">
                      <div className="text-xs font-bold font-mono text-amber-300">
                        Ou envie dividido em {processResult.splitParts.length} partes menores (máx. 18 MB cada):
                      </div>
                      <p className="text-[11px] text-[#e9edc9] leading-relaxed">
                        Baixe todas as partes abaixo e selecione todas juntas na tela de upload do GitHub (cada parte tem menos de 25 MB). O <span className="font-mono">build.yml</span> atualizado junta todas automaticamente antes de compilar o <span className="font-mono">.jar</span>. (No PC, usar <span className="font-mono">git push</span> ou <span className="font-mono">COMPILAR_MOD.bat</span> também aceita até 100 MB direto.)
                      </p>
                      <div className="flex flex-wrap gap-2 pt-1">
                        {processResult.splitParts.map((part, idx) => (
                          <a
                            key={part.name}
                            href={part.url}
                            className="px-3 py-2 bg-[#283618] hover:bg-[#334420] text-[#d8f3dc] text-xs font-mono font-bold rounded-lg border border-[#558237] inline-flex items-center space-x-1.5"
                          >
                            <Download className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              Parte {idx + 1}/{processResult.splitParts!.length} ({(part.size / (1024 * 1024)).toFixed(1)} MB)
                            </span>
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Botão de Download Principal */}
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-4">
                {processResult.downloadUrl && (
                  <a
                    href={processResult.downloadUrl}
                    className="w-full sm:w-auto px-8 py-4 bg-[#3a5a25] hover:bg-[#4a6b35] text-white font-bold font-mono text-sm sm:text-base rounded-xl shadow-xl border border-[#558237] flex items-center justify-center space-x-3 transition-transform hover:scale-105"
                  >
                    <Download className="w-6 h-6 shrink-0" />
                    <span>BAIXAR .JAR (1.12.2 FORGE)</span>
                  </a>
                )}
                <a
                  href={processResult.sourceZipUrl}
                  className="w-full sm:w-auto px-8 py-4 bg-[#3a5a25] hover:bg-[#4a6b35] text-white font-bold font-mono text-sm sm:text-base rounded-xl shadow-xl border border-[#558237] flex items-center justify-center space-x-3 transition-transform hover:scale-105"
                >
                  <FolderArchive className="w-6 h-6 shrink-0" />
                  <span>
                    BAIXAR PROJETO COMPLETO (.ZIP)
                    {processResult.sourceZipSize
                      ? ` (${(processResult.sourceZipSize / (1024 * 1024)).toFixed(1)} MB)`
                      : ''}
                  </span>
                </a>
              </div>

              {/* Resumo */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 text-left">
                <div className="bg-[#151210] p-4 rounded-xl border border-[#332a22]">
                  <div className="text-xs text-[#a3b18a]">Assets Copiados</div>
                  <div className="text-xl font-bold font-mono text-emerald-400 mt-1">{processResult.summary.kept} arquivos</div>
                </div>
                <div className="bg-[#151210] p-4 rounded-xl border border-[#332a22]">
                  <div className="text-xs text-[#a3b18a]">Regras Aplicadas</div>
                  <div className="text-xl font-bold font-mono text-amber-400 mt-1">{processResult.summary.adapted} módulos</div>
                </div>
                <div className="bg-[#151210] p-4 rounded-xl border border-[#332a22]">
                  <div className="text-xs text-[#a3b18a]">Classes Originais p/ Revisão</div>
                  <div className="text-xl font-bold font-mono text-[#e9edc9] mt-1">{processResult.summary.cut} arquivos</div>
                </div>
              </div>

              {/* Prévia do código Java gerado */}
              {processResult.generatedCode && (
                <div className="bg-[#151210] border border-[#332a22] rounded-xl overflow-hidden text-left">
                  <div className="px-4 py-3 bg-[#1c1815] border-b border-[#332a22] flex items-center justify-between gap-2">
                    <span className="text-xs font-mono text-[#ccd5ae] truncate">
                      {processResult.mainFileName || 'Main.java'}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyCode}
                      className="px-3 py-1.5 bg-[#283618] hover:bg-[#334420] text-[#d8f3dc] text-xs font-mono rounded-lg border border-[#558237] flex items-center space-x-1.5 shrink-0"
                    >
                      {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedCode ? 'Copiado!' : 'Copiar Código'}</span>
                    </button>
                  </div>
                  <pre className="p-4 text-[11px] font-mono text-[#d8f3dc] overflow-x-auto max-h-72 overflow-y-auto leading-relaxed">
                    {processResult.generatedCode}
                  </pre>
                </div>
              )}

              {/* Notas da IA se disponíveis */}
              {processResult.aiNotes && (
                <div className="bg-[#151210] border border-[#332a22] rounded-xl p-4 text-left space-y-2">
                  <h3 className="text-xs font-bold font-mono text-emerald-400 uppercase">Notas de Migração (Revisão Manual):</h3>
                  <div className="text-xs text-[#e9edc9] whitespace-pre-wrap leading-relaxed">{processResult.aiNotes}</div>
                </div>
              )}

              {/* Logs do processo */}
              {logs.length > 0 && (
                <div className="bg-[#151210] border border-[#332a22] rounded-xl p-4 text-left max-h-48 overflow-y-auto font-mono text-[11px] text-[#a3b18a] space-y-1">
                  {logs.map((log, idx) => (
                    <div key={idx}>{log}</div>
                  ))}
                </div>
              )}

              <div className="pt-2 flex justify-center">
                <button
                  onClick={() => {
                    setSelectedFile(null);
                    setMetadata(null);
                    setReport(null);
                    setProcessResult(null);
                    setStep('upload');
                  }}
                  className="w-full sm:w-auto px-6 py-2.5 bg-[#283618] hover:bg-[#334420] text-[#ccd5ae] text-sm font-bold font-mono rounded-xl border border-[#606c38] transition-all"
                >
                  Converter Outro Mod
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
