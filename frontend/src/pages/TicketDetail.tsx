import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Sparkles, FileText, MessageSquarePlus, Bot, Mail, Trash2, Pencil, SlidersHorizontal, X, Lock, Mic, MicOff, MessageCircle, RefreshCw, Send, Paperclip } from 'lucide-react';
import { api } from '../lib/api';
import { StatusBadge, CategoryBadge, ProductBadge } from '../components/StatusBadge';
import { TICKET_STATUSES, TICKET_CATEGORIES, TICKET_TYPES, formatStatus, formatCategory, formatType } from '../lib/constants';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';

interface AttachmentDraft {
  id: string;
  filename: string;
  mimeType: string;
  dataBase64: string;
  size: number;
  previewUrl?: string; // object URL for image previews
}

const MAX_ATTACH_MB = 15;

// Read picked File objects into base64 drafts. Skips files over the size limit and
// reports their names via onTooLarge.
async function readFilesToDrafts(files: FileList, onTooLarge: (name: string) => void): Promise<AttachmentDraft[]> {
  const drafts: AttachmentDraft[] = [];
  for (const file of Array.from(files)) {
    if (file.size > MAX_ATTACH_MB * 1024 * 1024) { onTooLarge(file.name); continue; }
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(((reader.result as string).split(',')[1]) || '');
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    drafts.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      filename: file.name,
      mimeType: file.type || 'application/octet-stream',
      dataBase64,
      size: file.size,
      previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
    });
  }
  return drafts;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default function TicketDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [replyBody, setReplyBody] = useState('');
  const [sendEmail, setSendEmail] = useState(false);
  const [error, setError] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [commentError, setCommentError] = useState('');
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [updateForm, setUpdateForm] = useState({ status: '', category: '', assignedToId: '', priority: '', product: '', type: '' });
  const [showUpdate, setShowUpdate] = useState(false);
  const [showTranslation, setShowTranslation] = useState(false);

  // Reply attachments — separate drafts for the main composer and the WhatsApp mini window.
  const [attachments, setAttachments] = useState<AttachmentDraft[]>([]);
  const [waAttachments, setWaAttachments] = useState<AttachmentDraft[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const waFileInputRef = useRef<HTMLInputElement>(null);

  const [waReplyBody, setWaReplyBody] = useState('');
  const [waReplyError, setWaReplyError] = useState('');
  const waChatEndRef = useRef<HTMLDivElement>(null);

  const [isListening, setIsListening] = useState(false);
  const [interimText, setInterimText] = useState('');
  const [speechSupported, setSpeechSupported] = useState(false);
  const recognitionRef = useRef<any>(null);
  const isListeningRef = useRef(false);

  const { data, isLoading: loading, isError, error: queryError } = useQuery({
    queryKey: ['ticket', id],
    queryFn: () => api.tickets.get(id!),
    enabled: !!id,
    retry: false,
  });

  const { data: usersData } = useQuery({
    queryKey: ['users'],
    queryFn: () => api.users.list(),
  });

  const { data: waData, isLoading: waLoading, isError: waError, error: waQueryError, refetch: waRefetch } = useQuery({
    queryKey: ['whatsapp-chat', id],
    queryFn: () => api.tickets.getWhatsAppChat(id!),
    enabled: !!id && data?.ticket?.source === 'WHATSAPP',
    staleTime: 60_000,
  });

  const ticket = data?.ticket ?? null;

  useEffect(() => {
    if (ticket) {
      setUpdateForm({ status: ticket.status, category: ticket.category, assignedToId: ticket.assignedTo?.id ?? '', priority: ticket.priority, product: ticket.product ?? '', type: ticket.type });
    }
  }, [ticket]);

  useEffect(() => {
    setSpeechSupported('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);
  }, []);

  useEffect(() => {
    if (waData?.messages?.length) {
      waChatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [waData?.messages]);

  const startListening = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return;

    const recognition = new SR();
    // Single-utterance mode: Chrome gives exactly ONE final transcript per session.
    // We restart manually between utterances, which eliminates the overlap/duplication
    // that continuous: true causes (it re-fires cumulative phrases as finals).
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = 'en-US';

    recognition.onresult = (event: any) => {
      const result = event.results[0];
      const transcript = result[0].transcript;
      if (result.isFinal) {
        setReplyBody((prev) => {
          const sep = prev && !prev.endsWith(' ') ? ' ' : '';
          return prev + sep + transcript.trim() + ' ';
        });
        setInterimText('');
      } else {
        setInterimText(transcript);
      }
    };

    recognition.onend = () => {
      setInterimText('');
      if (isListeningRef.current) {
        // Start a fresh instance — previous session's results are gone, no duplication
        startListening();
      } else {
        setIsListening(false);
      }
    };

    recognition.onerror = (event: any) => {
      // 'no-speech' is non-fatal — onend fires next and we restart
      if (event.error === 'not-allowed') {
        isListeningRef.current = false;
        setIsListening(false);
        setInterimText('');
      }
    };

    recognitionRef.current = recognition;
    // Only set state on the first call — recursive restarts skip this
    if (!isListeningRef.current) {
      isListeningRef.current = true;
      setIsListening(true);
    }
    recognition.start();
  };

  const stopListening = () => {
    // Set ref first so onend doesn't restart
    isListeningRef.current = false;
    setIsListening(false);
    setInterimText('');
    recognitionRef.current?.abort();
    recognitionRef.current = null;
  };

  const invalidate = () => qc.invalidateQueries({ queryKey: ['ticket', id] });

  const updateMutation = useMutation({
    mutationFn: (patch: Partial<{ status: string; category: string; assignedToId: string | null; priority: string; product: string | null; type: string }>) =>
      api.tickets.update(id!, patch),
    onSuccess: () => { invalidate(); setShowUpdate(false); },
  });

  const classifyMutation = useMutation({ mutationFn: () => api.tickets.classify(id!), onSuccess: invalidate });
  const summarizeMutation = useMutation({ mutationFn: () => api.tickets.summarize(id!), onSuccess: invalidate });
  const suggestReplyMutation = useMutation({
    mutationFn: () => api.tickets.suggestReply(id!),
    onSuccess: ({ ticket: t }) => { invalidate(); setReplyBody(t.suggestedReply || ''); },
  });
  const deleteMutation = useMutation({
    mutationFn: () => api.tickets.delete(id!),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['tickets'] }); navigate('/tickets'); },
  });
  const replyMutation = useMutation({
    mutationFn: ({ body, sendEmail, attachments }: { body: string; sendEmail: boolean; attachments?: AttachmentDraft[] }) =>
      api.tickets.addReply(
        id!,
        body,
        sendEmail,
        attachments?.map((a) => ({ filename: a.filename, mimeType: a.mimeType, dataBase64: a.dataBase64 })),
      ),
    onSuccess: () => {
      setReplyBody(''); setSendEmail(false); setError('');
      setWaReplyBody(''); setWaReplyError('');
      setAttachments([]); setWaAttachments([]);
      invalidate();
      if (data?.ticket?.source === 'WHATSAPP') {
        setTimeout(() => {
          qc.invalidateQueries({ queryKey: ['whatsapp-chat', id] });
          setTimeout(() => waChatEndRef.current?.scrollIntoView({ behavior: 'smooth' }), 300);
        }, 2000);
      }
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Failed to send reply'),
  });
  const commentMutation = useMutation({
    mutationFn: (body: string) => api.tickets.addComment(id!, body),
    onSuccess: () => { setCommentBody(''); setCommentError(''); invalidate(); },
    onError: (e) => setCommentError(e instanceof Error ? e.message : 'Failed to save comment'),
  });

  const detectLanguageMutation = useMutation({
    mutationFn: () => api.tickets.detectLanguage(id!),
    onSuccess: () => invalidate(),
  });

  const aiLoading =
    classifyMutation.isPending ? 'classify' :
    summarizeMutation.isPending ? 'summarize' :
    suggestReplyMutation.isPending ? 'suggest-reply' : null;

  const runAI = (action: 'classify' | 'summarize' | 'suggest-reply') => {
    setError('');
    if (action === 'classify') classifyMutation.mutate();
    else if (action === 'summarize') summarizeMutation.mutate();
    else suggestReplyMutation.mutate();
  };

  const aiError = (classifyMutation.error ?? summarizeMutation.error ?? suggestReplyMutation.error)?.message;

  if (loading) {
    return (
      <div className="space-y-4 animate-fade-in">
        <div className="h-6 w-24 bg-slate-100 rounded-lg animate-pulse" />
        <div className="h-48 bg-white rounded-2xl border border-slate-100 animate-pulse" />
        <div className="h-36 bg-white rounded-2xl border border-slate-100 animate-pulse" />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="space-y-3 animate-fade-in">
        <Button variant="ghost" size="sm" onClick={() => navigate('/tickets')} className="text-slate-500 -ml-2">
          <ArrowLeft className="w-4 h-4 mr-1" /> Back to Tickets
        </Button>
        <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-4 py-3">
          {(queryError as Error)?.message === 'Ticket not found'
            ? 'This ticket does not exist.'
            : `Failed to load ticket: ${(queryError as Error)?.message}`}
        </div>
      </div>
    );
  }

  if (!ticket) return null;

  const comments = ticket.replies?.filter((r) => r.isInternal) ?? [];
  const replies = ticket.replies?.filter((r) => !r.isInternal) ?? [];

  return (
    <div className="animate-fade-in">
      {/* Delete dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <DialogContent className="sm:max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-slate-900 font-bold">Delete Ticket</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">
            Are you sure you want to delete this ticket? This action cannot be undone.
          </p>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeleteDialogOpen(false)} className="rounded-full">Cancel</Button>
            <Button variant="destructive" onClick={() => deleteMutation.mutate()} disabled={deleteMutation.isPending} className="rounded-full">
              {deleteMutation.isPending ? 'Deleting…' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Back + delete row — full width above the grid */}
      <div className="flex items-center justify-between mb-5">
        <Button variant="ghost" size="sm" onClick={() => navigate('/tickets')}
          className="text-slate-500 hover:text-slate-800 -ml-2 transition-colors duration-150">
          <ArrowLeft className="w-4 h-4 mr-1" /> Back to Tickets
        </Button>
        <Button variant="destructive" size="sm" onClick={() => setDeleteDialogOpen(true)}
          className="rounded-full text-xs font-semibold transition-all duration-150">
          <Trash2 className="w-3.5 h-3.5 mr-1.5" /> Delete
        </Button>
      </div>

      {/* Two-column grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_300px] gap-6 items-start">

        {/* LEFT column */}
        <div className="space-y-5">

          {/* Header card */}
          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2.5 flex-wrap mb-2">
                  <span className="text-sm font-bold text-slate-400 tabular-nums shrink-0" title="Ticket number">
                    #{String(ticket.number).padStart(4, '0')}
                  </span>
                  <h1 className="text-lg font-bold text-slate-900 leading-snug">{ticket.subject}</h1>
                  {showUpdate ? (
                    <button onClick={() => setShowUpdate(false)}
                      className="flex items-center gap-1 text-xs font-semibold text-slate-500 hover:text-slate-700 px-2.5 py-1 rounded-full border border-slate-200 hover:bg-slate-50 transition-all duration-150">
                      <X className="w-3 h-3" /> Cancel
                    </button>
                  ) : (
                    <button onClick={() => setShowUpdate(true)}
                      className="flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 px-2.5 py-1 rounded-full border border-blue-200 bg-blue-50 hover:bg-blue-100 transition-all duration-150">
                      <Pencil className="w-3 h-3" /> Update
                    </button>
                  )}
                </div>
                <p className="text-sm text-slate-500">
                  From <span className="font-semibold text-slate-700">{ticket.fromName}</span>
                  {' · '}
                  <a href={`mailto:${ticket.fromEmail}`} className="hover:text-blue-600 transition-colors duration-150">
                    {ticket.fromEmail}
                  </a>
                  {' · '}
                  {new Date(ticket.createdAt).toLocaleString()}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0 flex-wrap justify-end">
                {ticket.detectedLanguage && ticket.detectedLanguage !== 'en' && (
                  <Badge className="text-[10px] h-5 px-2 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-semibold">
                    🌐 {ticket.detectedLanguageName}
                  </Badge>
                )}
                {ticket.product && <ProductBadge product={ticket.product} />}
                <CategoryBadge category={ticket.category} />
                <StatusBadge status={ticket.status} />
              </div>
            </div>

            {/* Body */}
            {ticket.detectedLanguage && ticket.detectedLanguage !== 'en' && (
              <div className="mt-5 flex items-center gap-2">
                {ticket.translatedBody ? (
                  <>
                    <button
                      onClick={() => setShowTranslation(false)}
                      className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition-all duration-150 ${
                        !showTranslation
                          ? 'bg-slate-700 text-white border-slate-700'
                          : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300 hover:text-slate-700'
                      }`}
                    >
                      View Original
                    </button>
                    <button
                      onClick={() => setShowTranslation(true)}
                      className={`text-xs font-semibold px-3 py-1.5 rounded-full border transition-all duration-150 ${
                        showTranslation
                          ? 'bg-amber-500 text-white border-amber-500'
                          : 'bg-white text-amber-600 border-amber-200 hover:border-amber-300 hover:bg-amber-50'
                      }`}
                    >
                      🌐 View in English
                    </button>
                  </>
                ) : (
                  <button
                    onClick={() => detectLanguageMutation.mutate()}
                    disabled={detectLanguageMutation.isPending}
                    className="text-xs font-semibold px-3 py-1.5 rounded-full border bg-white text-amber-600 border-amber-200 hover:border-amber-300 hover:bg-amber-50 transition-all duration-150 disabled:opacity-50"
                  >
                    {detectLanguageMutation.isPending ? 'Translating…' : '🌐 Translate to English'}
                  </button>
                )}
              </div>
            )}
            <div className="mt-3 bg-slate-50 border border-slate-100 rounded-xl px-5 py-4 text-sm text-slate-700 whitespace-pre-wrap leading-relaxed">
              {showTranslation && ticket.translatedBody ? ticket.translatedBody : ticket.body}
            </div>

          </div>

          {/* AI Tools */}
          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-32 h-32 bg-gradient-to-bl from-blue-50 to-transparent rounded-2xl" />
            <div className="relative z-10">
              <div className="flex items-center gap-2 mb-4">
                <div className="w-7 h-7 rounded-lg bg-blue-600 flex items-center justify-center">
                  <Sparkles className="w-3.5 h-3.5 text-white" />
                </div>
                <h2 className="text-sm font-bold text-slate-800">AI Tools</h2>
              </div>

              <div className="flex flex-wrap gap-2 mb-4">
                {[
                  { action: 'classify' as const, label: 'Classify', loadingLabel: 'Classifying…', icon: FileText, style: 'bg-purple-50 text-purple-700 border-purple-200 hover:bg-purple-100' },
                  { action: 'summarize' as const, label: 'Summarize', loadingLabel: 'Summarizing…', icon: FileText, style: 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100' },
                  { action: 'suggest-reply' as const, label: 'Suggest Reply', loadingLabel: 'Generating…', icon: MessageSquarePlus, style: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100' },
                ].map(({ action, label, loadingLabel, icon: Icon, style }) => (
                  <button key={action} onClick={() => runAI(action)} disabled={!!aiLoading}
                    className={`inline-flex items-center gap-2 text-sm px-4 py-2 rounded-full border font-semibold transition-all duration-150 disabled:opacity-50 ${style}`}>
                    <Icon className="w-3.5 h-3.5" />
                    {aiLoading === action ? loadingLabel : label}
                  </button>
                ))}
              </div>

              {aiError && (
                <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-4 py-3 mb-3 animate-fade-in">
                  {aiError}
                </div>
              )}

              {ticket.summary && (
                <div className="bg-slate-50 border border-slate-100 rounded-xl px-4 py-3 animate-fade-in">
                  <div className="flex items-center gap-2 mb-2">
                    <Bot className="w-3.5 h-3.5 text-blue-500" />
                    <p className="text-xs font-bold text-slate-600">AI Summary</p>
                  </div>
                  <p className="text-sm text-slate-700 leading-relaxed">{ticket.summary}</p>
                </div>
              )}
            </div>
          </div>

          {/* WhatsApp Chat History */}
          {ticket.source === 'WHATSAPP' && (
            <div className="rounded-2xl overflow-hidden border border-slate-200 shadow-md">

              {/* WhatsApp Header */}
              <div style={{ backgroundColor: '#075E54' }} className="px-4 py-3 flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-full bg-green-200 flex items-center justify-center text-sm font-bold text-green-800 shrink-0">
                    {ticket.fromName?.charAt(0)?.toUpperCase() || '?'}
                  </div>
                  <div>
                    <p className="text-white font-semibold text-sm leading-tight">
                      {waData?.chatName || ticket.fromName}
                    </p>
                    <p className="text-green-300 text-[11px]">
                      {ticket.fromPhone && ticket.fromPhone.replace(/\D/g, '').length > 15
                        ? 'WhatsApp Group'
                        : ticket.fromPhone}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => waRefetch()}
                  disabled={waLoading}
                  title="Refresh chat"
                  className="text-white opacity-70 hover:opacity-100 transition-opacity disabled:opacity-30 p-1"
                >
                  <RefreshCw className={`w-4 h-4 ${waLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              {/* Chat body */}
              <div
                style={{ backgroundColor: '#E5DDD5' }}
                className="px-4 py-4 h-[380px] overflow-y-auto space-y-1.5"
              >
                {waLoading && (
                  <div className="space-y-3 py-2">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className={`flex ${i % 2 === 0 ? 'justify-end' : 'justify-start'}`}>
                        <div className="h-12 w-48 bg-white/60 rounded-xl animate-pulse" />
                      </div>
                    ))}
                  </div>
                )}

                {waError && (
                  <div className="text-sm text-red-700 bg-white rounded-xl px-4 py-3 text-center shadow-sm">
                    {(waQueryError as Error)?.message || 'Failed to load WhatsApp chat'}
                  </div>
                )}

                {!waLoading && !waError && waData?.messages && (
                  waData.messages.length === 0 ? (
                    <p className="text-sm text-slate-500 text-center py-6 bg-white/50 rounded-xl">No messages found</p>
                  ) : (
                    waData.messages.map((msg, i) => (
                      <div key={i} className={`flex ${msg.type === 'outgoing' ? 'justify-end' : 'justify-start'}`}>
                        <div
                          style={{
                            backgroundColor: msg.type === 'outgoing' ? '#DCF8C6' : '#FFFFFF',
                            borderRadius: msg.type === 'outgoing' ? '8px 2px 8px 8px' : '2px 8px 8px 8px',
                          }}
                          className="max-w-[78%] px-3 py-1.5 shadow-sm"
                        >
                          {msg.type === 'incoming' && msg.senderName && (
                            <p style={{ color: '#075E54' }} className="text-[11px] font-bold mb-0.5 leading-tight">
                              {msg.senderName}
                            </p>
                          )}
                          {msg.isMedia ? (
                            msg.mediaType === 'imageMessage' && msg.downloadUrl ? (
                              <div>
                                <img
                                  src={msg.downloadUrl}
                                  alt="image"
                                  className="rounded-lg max-w-[220px] max-h-[200px] object-cover cursor-pointer"
                                  onClick={() => window.open(msg.downloadUrl, '_blank')}
                                />
                                {msg.caption && <p className="text-sm text-slate-700 mt-1">{msg.caption}</p>}
                              </div>
                            ) : msg.mediaType === 'videoMessage' && msg.downloadUrl ? (
                              <div>
                                <video src={msg.downloadUrl} controls className="rounded-lg max-w-[220px]" />
                                {msg.caption && <p className="text-sm text-slate-700 mt-1">{msg.caption}</p>}
                              </div>
                            ) : (
                              <a
                                href={msg.downloadUrl || '#'}
                                target="_blank"
                                rel="noreferrer"
                                className="text-sm flex items-center gap-1.5 text-blue-600 hover:underline"
                              >
                                <Paperclip className="w-3.5 h-3.5 shrink-0" />
                                {msg.mediaType === 'audioMessage' ? '🎵 Audio' :
                                 msg.mediaType === 'documentMessage' ? '📄 Document' :
                                 msg.mediaType === 'stickerMessage' ? '🎭 Sticker' : '📎 Media'}
                                {msg.caption && ` — ${msg.caption}`}
                              </a>
                            )
                          ) : (
                            <p className="text-sm text-slate-800 whitespace-pre-wrap leading-snug">{msg.textMessage}</p>
                          )}
                          <p className="text-[10px] text-slate-400 text-right mt-0.5 leading-none">
                            {new Date(msg.timestamp * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </p>
                        </div>
                      </div>
                    ))
                  )
                )}
                <div ref={waChatEndRef} />
              </div>

              {/* Reply box */}
              <div style={{ backgroundColor: '#F0F0F0' }} className="border-t border-slate-200">
                {/* Attachment previews */}
                {waAttachments.length > 0 && (
                  <div className="flex flex-wrap gap-2 px-3 pt-2">
                    {waAttachments.map((a) => (
                      <div key={a.id} className="relative flex items-center gap-2 pl-2 pr-6 py-1 rounded-lg border border-slate-200 bg-white max-w-[180px]">
                        {a.previewUrl ? (
                          <img src={a.previewUrl} alt={a.filename} className="w-7 h-7 rounded object-cover shrink-0" />
                        ) : (
                          <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <span className="text-[11px] font-medium text-slate-700 truncate">{a.filename}</span>
                        <button
                          type="button"
                          onClick={() => setWaAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                          className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full flex items-center justify-center text-slate-400 hover:text-red-500"
                          title="Remove"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <input
                  ref={waFileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={async (e) => {
                    if (!e.target.files?.length) return;
                    const drafts = await readFilesToDrafts(e.target.files, (name) => setWaReplyError(`"${name}" is too large (max ${MAX_ATTACH_MB} MB).`));
                    setWaAttachments((prev) => [...prev, ...drafts]);
                    e.target.value = '';
                  }}
                />
                <div className="px-3 py-2 flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() => waFileInputRef.current?.click()}
                    title="Attach files or images"
                    className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-slate-500 hover:text-[#075E54] hover:bg-white transition-colors"
                  >
                    <Paperclip className="w-5 h-5" />
                  </button>
                  <textarea
                    rows={1}
                    value={waReplyBody}
                    onChange={(e) => { setWaReplyBody(e.target.value); e.target.style.height = 'auto'; e.target.style.height = Math.min(e.target.scrollHeight, 120) + 'px'; }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        if ((waReplyBody.trim() || waAttachments.length > 0) && !replyMutation.isPending) {
                          replyMutation.mutate({ body: waReplyBody, sendEmail: true, attachments: waAttachments });
                        }
                      }
                    }}
                    placeholder="Type a message…"
                    className="flex-1 resize-none bg-white rounded-2xl px-4 py-2 text-sm text-slate-800 outline-none border-0 shadow-sm leading-snug overflow-hidden"
                    style={{ minHeight: '40px', maxHeight: '120px' }}
                  />
                  <button
                    onClick={() => {
                      if ((waReplyBody.trim() || waAttachments.length > 0) && !replyMutation.isPending) {
                        replyMutation.mutate({ body: waReplyBody, sendEmail: true, attachments: waAttachments });
                      }
                    }}
                    disabled={replyMutation.isPending || (!waReplyBody.trim() && waAttachments.length === 0)}
                    style={{ backgroundColor: '#075E54' }}
                    className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 disabled:opacity-40 transition-opacity"
                  >
                    <Send className="w-4 h-4 text-white" />
                  </button>
                </div>
              </div>
              {waReplyError && (
                <p className="text-xs text-red-600 px-4 py-1">{waReplyError}</p>
              )}
            </div>
          )}

          {/* Replies */}
          {replies.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6">
              <h2 className="text-sm font-bold text-slate-800 mb-4">
                Replies
                <span className="ml-2 text-xs font-semibold text-slate-400 bg-slate-100 px-2 py-0.5 rounded-full">
                  {replies.length}
                </span>
              </h2>
              <div className="space-y-3">
                {replies.map((reply) => {
                  // A reply that is neither AI nor from an internal agent is the customer's
                  // own message (an inbound email follow-up threaded onto this ticket).
                  const isCustomer = !reply.isAI && !reply.author;
                  return (
                  <div key={reply.id}
                    className={`rounded-xl px-4 py-4 text-sm border ${
                      reply.isAI ? 'bg-blue-50/60 border-blue-100'
                        : isCustomer ? 'bg-amber-50/60 border-amber-100'
                        : 'bg-slate-50 border-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-2.5">
                      <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        reply.isAI ? 'bg-blue-600 text-white'
                          : isCustomer ? 'bg-amber-400 text-white'
                          : 'bg-slate-200 text-slate-600'
                      }`}>
                        {reply.isAI ? <Bot className="w-3 h-3" /> : ((isCustomer ? ticket.fromName : reply.author?.name)?.charAt(0) || 'A')}
                      </div>
                      <span className="font-semibold text-slate-700 text-xs">{isCustomer ? ticket.fromName : (reply.author?.name || 'Agent')}</span>
                      {reply.isAI && (
                        <Badge className="text-[10px] h-4 px-2 rounded-full bg-blue-100 text-blue-700 border-0 font-semibold hover:bg-blue-100">AI</Badge>
                      )}
                      {isCustomer && (
                        <Badge className="text-[10px] h-4 px-2 rounded-full bg-amber-100 text-amber-700 border-0 font-semibold hover:bg-amber-100 flex items-center gap-1">
                          <Mail className="w-2.5 h-2.5" /> Customer
                        </Badge>
                      )}
                      {reply.sentViaEmail && (
                        <Badge className="text-[10px] h-4 px-2 rounded-full bg-emerald-100 text-emerald-700 border-0 font-semibold hover:bg-emerald-100 flex items-center gap-1">
                          <Mail className="w-2.5 h-2.5" /> Sent
                        </Badge>
                      )}
                      {reply.sentViaWhatsApp && (
                        <Badge className="text-[10px] h-4 px-2 rounded-full bg-green-100 text-green-700 border-0 font-semibold hover:bg-green-100 flex items-center gap-1">
                          <MessageCircle className="w-2.5 h-2.5" /> WhatsApp
                        </Badge>
                      )}
                      <span className="text-xs text-slate-400 ml-auto">{new Date(reply.createdAt).toLocaleString()}</span>
                    </div>
                    {reply.body && <p className="text-slate-700 leading-relaxed whitespace-pre-wrap">{reply.body}</p>}
                    {reply.attachments && reply.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2 mt-3">
                        {reply.attachments.map((att, idx) => (
                          att.mimeType.startsWith('image/') ? (
                            <a key={idx} href={att.url} target="_blank" rel="noreferrer" className="block" title={att.filename}>
                              <img src={att.url} alt={att.filename} className="max-w-[160px] max-h-[160px] rounded-lg border border-slate-200 object-cover hover:opacity-90 transition-opacity" />
                            </a>
                          ) : (
                            <a key={idx} href={att.url} target="_blank" rel="noreferrer" className="flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50 transition-colors max-w-[220px]">
                              <FileText className="w-4 h-4 text-slate-400 shrink-0" />
                              <span className="min-w-0">
                                <span className="block text-xs font-medium text-slate-700 truncate">{att.filename}</span>
                                <span className="block text-[10px] text-slate-400">{formatBytes(att.size)}</span>
                              </span>
                            </a>
                          )
                        ))}
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Write reply */}
          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6">
            <h2 className="text-sm font-bold text-slate-800 mb-4">Write a Reply</h2>
            {error && (
              <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-4 py-3 mb-3 animate-fade-in">
                {error}
              </div>
            )}
            <Textarea
              rows={5}
              value={replyBody}
              onChange={(e) => setReplyBody(e.target.value)}
              placeholder="Type your reply here…"
              className={`resize-none bg-slate-50 border-slate-200 focus:bg-white transition-all duration-150 rounded-xl ${
                isListening ? 'border-red-300 focus:border-red-400 ring-2 ring-red-100' : 'focus:border-blue-400'
              }`}
            />
            {interimText && (
              <p className="mt-1.5 px-3 text-xs text-slate-400 italic animate-pulse">
                {interimText}…
              </p>
            )}

            {/* Attachment previews */}
            {attachments.length > 0 && (
              <div className="flex flex-wrap gap-2 mt-3">
                {attachments.map((a) => (
                  <div key={a.id} className="relative group flex items-center gap-2 pl-2 pr-7 py-1.5 rounded-lg border border-slate-200 bg-slate-50 max-w-[220px]">
                    {a.previewUrl ? (
                      <img src={a.previewUrl} alt={a.filename} className="w-8 h-8 rounded object-cover shrink-0" />
                    ) : (
                      <FileText className="w-5 h-5 text-slate-400 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-700 truncate">{a.filename}</p>
                      <p className="text-[10px] text-slate-400">{formatBytes(a.size)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
                      className="absolute top-1 right-1 w-5 h-5 rounded-full flex items-center justify-center text-slate-400 hover:text-red-500 hover:bg-red-50 transition-colors"
                      title="Remove"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Hidden file input for the main composer */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={async (e) => {
                if (!e.target.files?.length) return;
                const drafts = await readFilesToDrafts(e.target.files, (name) => setError(`"${name}" is too large (max ${MAX_ATTACH_MB} MB).`));
                setAttachments((prev) => [...prev, ...drafts]);
                e.target.value = '';
              }}
            />

            <div className="flex items-center justify-between mt-3">
              <label className="flex items-center gap-2 text-sm text-slate-500 cursor-pointer select-none hover:text-slate-700 transition-colors duration-150">
                <input
                  type="checkbox"
                  checked={sendEmail}
                  onChange={(e) => setSendEmail(e.target.checked)}
                  className="rounded border-slate-300 accent-blue-600"
                />
                {ticket.source === 'WHATSAPP' ? (
                  <><MessageCircle className="w-3.5 h-3.5 text-green-600" /> Send via WhatsApp to customer</>
                ) : (
                  <><Mail className="w-3.5 h-3.5" /> Send via email to customer</>
                )}
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title="Attach files or images"
                  className="flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border bg-white text-slate-500 border-slate-200 hover:border-blue-300 hover:text-blue-600 hover:bg-blue-50 transition-all duration-150"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  Attach
                </button>
                {speechSupported && (
                  <button
                    type="button"
                    onClick={isListening ? stopListening : startListening}
                    title={isListening ? 'Stop recording' : 'Speak your reply'}
                    className={`relative flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border transition-all duration-150 ${
                      isListening
                        ? 'bg-red-500 text-white border-red-500 shadow-sm shadow-red-200'
                        : 'bg-white text-slate-500 border-slate-200 hover:border-red-300 hover:text-red-500 hover:bg-red-50'
                    }`}
                  >
                    {isListening ? (
                      <>
                        <span className="absolute inset-0 rounded-full bg-red-400 opacity-30 animate-ping" />
                        <MicOff className="w-3.5 h-3.5 relative" />
                        <span className="relative">Stop</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-3.5 h-3.5" />
                        Speak
                      </>
                    )}
                  </button>
                )}
                <Button
                  onClick={() => replyMutation.mutate({ body: replyBody, sendEmail, attachments })}
                  disabled={replyMutation.isPending || (!replyBody.trim() && attachments.length === 0)}
                  size="sm"
                  className="rounded-full font-semibold px-5 transition-all duration-150"
                >
                  {replyMutation.isPending ? 'Sending…' : sendEmail ? 'Send Reply' : 'Save Reply'}
                </Button>
              </div>
            </div>
          </div>

        </div>

        {/* RIGHT column — Comments sidebar */}
        <div className="lg:sticky lg:top-6 space-y-3">

          {/* Update form */}
          {showUpdate && (
            <div className="bg-white rounded-2xl border border-blue-100 shadow-sm p-4 animate-fade-in">
              <div className="flex items-center gap-1.5 mb-3">
                <SlidersHorizontal className="w-3.5 h-3.5 text-blue-500" />
                <span className="text-xs font-bold text-blue-700">Update Details</span>
              </div>
              <div className="space-y-3">
                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1">Status</p>
                  <Select value={updateForm.status} onValueChange={(v) => setUpdateForm((f) => ({ ...f, status: v }))}>
                    <SelectTrigger className="h-9 text-sm w-full bg-white rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {TICKET_STATUSES.map((s) => <SelectItem key={s} value={s}>{formatStatus(s)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1">Section</p>
                  <Select value={updateForm.type} onValueChange={(v) => setUpdateForm((f) => ({ ...f, type: v }))}>
                    <SelectTrigger className="h-9 text-sm w-full bg-white rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {TICKET_TYPES.map((t) => <SelectItem key={t} value={t}>{formatType(t)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1">Category</p>
                  <Select value={updateForm.category} onValueChange={(v) => setUpdateForm((f) => ({ ...f, category: v }))}>
                    <SelectTrigger className="h-9 text-sm w-full bg-white rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent className="rounded-xl">
                      {TICKET_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{formatCategory(c)}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1">Priority</p>
                  <Select value={updateForm.priority} onValueChange={(v) => setUpdateForm((f) => ({ ...f, priority: v }))}>
                    <SelectTrigger className="h-9 text-sm w-full bg-white rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent className="rounded-xl">
                      <SelectItem value="URGENT">🔴 Urgent</SelectItem>
                      <SelectItem value="HIGH">🟠 High</SelectItem>
                      <SelectItem value="MEDIUM">🟡 Medium</SelectItem>
                      <SelectItem value="LOW">⚪ Low</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1">Product</p>
                  <Select value={updateForm.product || 'none'} onValueChange={(v) => setUpdateForm((f) => ({ ...f, product: v === 'none' ? '' : v }))}>
                    <SelectTrigger className="h-9 text-sm w-full bg-white rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent className="rounded-xl">
                      <SelectItem value="none">No product</SelectItem>
                      <SelectItem value="SAHAYAK">SahaYak</SelectItem>
                      <SelectItem value="SANGAM">Sangam</SelectItem>
                      <SelectItem value="SANCHAY">Sanchay</SelectItem>
                      <SelectItem value="SUGAM">Sugam</SelectItem>
                      <SelectItem value="SYNAPSE">Synapse</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 mb-1">Assigned to</p>
                  <Select
                    value={updateForm.assignedToId || 'unassigned'}
                    onValueChange={(v) => setUpdateForm((f) => ({ ...f, assignedToId: v === 'unassigned' ? '' : v }))}
                  >
                    <SelectTrigger className="h-9 text-sm w-full bg-white rounded-lg"><SelectValue /></SelectTrigger>
                    <SelectContent className="rounded-xl">
                      <SelectItem value="unassigned">Unassigned</SelectItem>
                      {(usersData?.users ?? []).map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="mt-4 flex justify-end">
                <Button size="sm" className="rounded-full font-semibold px-5 transition-all duration-150"
                  onClick={() => updateMutation.mutate({
                    status: updateForm.status,
                    category: updateForm.category,
                    type: updateForm.type,
                    priority: updateForm.priority,
                    assignedToId: updateForm.assignedToId || null,
                    product: updateForm.product || null,
                  })}
                  disabled={updateMutation.isPending}
                >
                  {updateMutation.isPending ? 'Saving…' : 'Save Changes'}
                </Button>
              </div>
            </div>
          )}

          {/* Add comment card */}
          <div className="bg-white rounded-2xl border border-amber-100 shadow-sm p-4">
            <div className="flex items-center gap-2 mb-3">
              <Lock className="w-3.5 h-3.5 text-amber-500" />
              <h2 className="text-sm font-bold text-slate-800">Comments</h2>
              <span className="text-[10px] text-amber-600 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full font-semibold ml-auto">
                Internal only
              </span>
            </div>

            {/* Existing comments */}
            {comments.length > 0 && (
              <div className="space-y-2 mb-3">
                {comments.map((comment) => (
                  <div key={comment.id} className="rounded-xl px-3 py-3 text-sm border bg-amber-50/60 border-amber-200">
                    <div className="flex items-center gap-1.5 mb-1.5">
                      <div className="w-5 h-5 rounded-full bg-amber-400 flex items-center justify-center text-[9px] font-bold text-white shrink-0">
                        {comment.author?.name?.charAt(0) || 'A'}
                      </div>
                      <span className="font-semibold text-slate-700 text-xs">{comment.author?.name || 'Agent'}</span>
                      <span className="text-[10px] text-slate-400 ml-auto shrink-0">{new Date(comment.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="text-slate-700 leading-relaxed whitespace-pre-wrap text-xs">{comment.body}</p>
                  </div>
                ))}
              </div>
            )}

            {commentError && (
              <div className="text-xs text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2 mb-2 animate-fade-in">
                {commentError}
              </div>
            )}

            <Textarea
              rows={3}
              value={commentBody}
              onChange={(e) => setCommentBody(e.target.value)}
              placeholder="Leave an internal note for your team…"
              className="resize-none bg-amber-50/40 border-amber-200 focus:bg-white focus:border-amber-400 transition-all duration-150 rounded-xl text-sm"
            />
            <div className="flex justify-end mt-2">
              <Button
                onClick={() => commentMutation.mutate(commentBody)}
                disabled={commentMutation.isPending || !commentBody.trim()}
                size="sm"
                className="rounded-full font-semibold px-4 text-xs transition-all duration-150"
              >
                {commentMutation.isPending ? 'Saving…' : 'Save Comment'}
              </Button>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}
