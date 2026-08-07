import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Plus, Pencil, Trash2, Search, X } from 'lucide-react';
import { api } from '../lib/api';
import { KnowledgeBaseEntry } from '../types';
import { formatCategory } from '../lib/constants';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';

const CATEGORIES = ['GENERAL_QUESTION', 'TECHNICAL_QUESTION', 'REFUND_REQUEST'] as const;

const categoryMeta: Record<string, { label: string; color: string }> = {
  GENERAL_QUESTION:   { label: 'General',   color: 'bg-sky-50 text-sky-700 border-sky-200' },
  TECHNICAL_QUESTION: { label: 'Technical', color: 'bg-purple-50 text-purple-700 border-purple-200' },
  REFUND_REQUEST:     { label: 'Refund',    color: 'bg-amber-50 text-amber-700 border-amber-200' },
};

const emptyForm = { title: '', content: '', category: 'GENERAL_QUESTION' };

export default function KnowledgeBase() {
  const qc = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editEntry, setEditEntry] = useState<KnowledgeBaseEntry | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  const { data, isLoading } = useQuery({
    queryKey: ['knowledge-base'],
    queryFn: () => api.knowledgeBase.list(),
  });

  const entries: KnowledgeBaseEntry[] = data?.entries ?? [];
  const invalidate = () => qc.invalidateQueries({ queryKey: ['knowledge-base'] });

  const saveMutation = useMutation({
    mutationFn: () =>
      editEntry
        ? api.knowledgeBase.update(editEntry.id, form)
        : api.knowledgeBase.create(form),
    onSuccess: () => { invalidate(); closeDialog(); },
    onError: (e) => setError(e instanceof Error ? e.message : 'Failed to save'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.knowledgeBase.delete(id),
    onSuccess: invalidate,
    onError: (e) => alert(e instanceof Error ? e.message : 'Failed to delete'),
  });

  const openCreate = () => { setEditEntry(null); setForm(emptyForm); setError(''); setDialogOpen(true); };
  const openEdit = (entry: KnowledgeBaseEntry) => {
    setEditEntry(entry);
    setForm({ title: entry.title, content: entry.content, category: entry.category || 'GENERAL_QUESTION' });
    setError('');
    setDialogOpen(true);
  };
  const closeDialog = () => { setDialogOpen(false); setEditEntry(null); setForm(emptyForm); setError(''); };

  const filtered = entries.filter((e) => {
    const matchesCat = categoryFilter === 'ALL' || e.category === categoryFilter;
    const q = search.toLowerCase().trim();
    const matchesSearch = !q || e.title.toLowerCase().includes(q) || e.content.toLowerCase().includes(q);
    return matchesCat && matchesSearch;
  });

  if (isLoading) {
    return (
      <div className="space-y-4 animate-fade-in">
        <div className="h-8 w-40 bg-slate-100 rounded-lg animate-pulse" />
        <div className="space-y-3">
          {[...Array(4)].map((_, i) => <div key={i} className="h-24 bg-white rounded-2xl border border-slate-100 animate-pulse" />)}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Knowledge Base</h1>
          <p className="text-sm text-slate-500 mt-1">
            Articles the AI uses to auto-resolve tickets, suggest replies, and answer via Ganga
          </p>
        </div>
        <Button onClick={openCreate} className="rounded-full font-semibold px-5 shadow-sm shadow-blue-200">
          <Plus className="w-4 h-4 mr-1.5" /> New Article
        </Button>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
          <Input
            placeholder="Search articles…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 rounded-full"
          />
        </div>
        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger className="w-44 rounded-full"><SelectValue /></SelectTrigger>
          <SelectContent className="rounded-xl">
            <SelectItem value="ALL">All Categories</SelectItem>
            {CATEGORIES.map((c) => <SelectItem key={c} value={c}>{formatCategory(c)}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {/* List */}
      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 bg-white rounded-2xl border border-slate-100 shadow-sm text-center">
          <div className="w-14 h-14 rounded-2xl bg-blue-50 flex items-center justify-center mb-4">
            <BookOpen className="w-7 h-7 text-blue-400" />
          </div>
          <p className="text-base font-bold text-slate-700">
            {entries.length === 0 ? 'No articles yet' : 'No matching articles'}
          </p>
          <p className="text-sm text-slate-400 mt-1 mb-4">
            {entries.length === 0
              ? 'Add your first article, or import the bundled KB with "npm run db:seed:kb"'
              : 'Try a different search or category filter'}
          </p>
          {entries.length === 0 && (
            <Button onClick={openCreate} className="rounded-full font-semibold px-5">
              <Plus className="w-4 h-4 mr-1.5" /> New Article
            </Button>
          )}
        </div>
      ) : (
        <>
          <p className="text-xs text-slate-400 font-medium">{filtered.length} article{filtered.length !== 1 ? 's' : ''}</p>
          <div className="space-y-3">
            {filtered.map((entry) => {
              const meta = categoryMeta[entry.category] ?? categoryMeta.GENERAL_QUESTION;
              return (
                <div key={entry.id} className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5 flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-sm font-bold text-slate-900">{entry.title}</h2>
                      <Badge className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${meta.color}`}>
                        {meta.label}
                      </Badge>
                    </div>
                    <p className="text-sm text-slate-500 mt-1.5 whitespace-pre-wrap line-clamp-3">{entry.content}</p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => openEdit(entry)}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-all"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => { if (confirm(`Delete "${entry.title}"?`)) deleteMutation.mutate(entry.id); }}
                      className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 transition-all"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Create / Edit Dialog */}
      <Dialog open={dialogOpen} onOpenChange={(o) => { if (!o) closeDialog(); }}>
        <DialogContent className="sm:max-w-lg rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-slate-900 font-bold flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-blue-600" />
              {editEntry ? 'Edit Article' : 'New Article'}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {error && <p className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-3 py-2">{error}</p>}
            <div className="space-y-1.5">
              <Label>Title / Question</Label>
              <Input
                placeholder="e.g. How do I reset my password?"
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Category</Label>
              <Select value={form.category} onValueChange={(v) => setForm((f) => ({ ...f, category: v }))}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent className="rounded-xl">
                  {CATEGORIES.map((c) => <SelectItem key={c} value={c}>{formatCategory(c)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Answer / Content</Label>
              <Textarea
                rows={8}
                placeholder="Write the answer the AI should use for this topic…"
                value={form.content}
                onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
                className="resize-none text-sm rounded-xl"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDialog} className="rounded-full">
              <X className="w-4 h-4 mr-1" /> Cancel
            </Button>
            <Button
              onClick={() => {
                if (!form.title.trim() || !form.content.trim()) { setError('Title and content are required'); return; }
                saveMutation.mutate();
              }}
              disabled={saveMutation.isPending}
              className="rounded-full font-semibold"
            >
              {saveMutation.isPending ? 'Saving…' : editEntry ? 'Save Changes' : 'Create Article'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
