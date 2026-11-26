import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, Plus, Pencil, Trash2, User, Phone, Inbox, Clock, CheckCircle2, XCircle, Sparkles, Users, Eye, Search } from 'lucide-react';
import { api } from '../lib/api';
import type { Meeting, MeetingStatus } from '../types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';

const STATUS_META: Record<MeetingStatus, { label: string; color: string; bg: string; border: string }> = {
  UPCOMING:  { label: 'Upcoming',  color: '#1e40af', bg: '#eff6ff', border: '#bfdbfe' },
  DONE:      { label: 'Done',      color: '#166534', bg: '#f0fdf4', border: '#bbf7d0' },
  CANCELLED: { label: 'Cancelled', color: '#9f1239', bg: '#fff1f2', border: '#fecdd3' },
};

const FILTERS: { key: string; label: string }[] = [
  { key: '', label: 'All' },
  { key: 'UPCOMING', label: 'Upcoming' },
  { key: 'DONE', label: 'Done' },
  { key: 'CANCELLED', label: 'Cancelled' },
];

const EMPTY_FORM = { title: '', withName: '', withContact: '', scheduledAt: '', agenda: '', status: 'UPCOMING' as MeetingStatus };

// ISO string -> value for <input type="datetime-local"> in the browser's local time.
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">{label}</div>
      <div className="text-slate-700 leading-relaxed">{children}</div>
    </div>
  );
}

export default function Meetings() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState('');
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [detailMeeting, setDetailMeeting] = useState<Meeting | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['meetings'],
    queryFn: () => api.meetings.list(),
  });
  const meetings: Meeting[] = data?.meetings ?? [];
  const q = search.trim().toLowerCase();
  const filtered = meetings.filter((m) => {
    if (filter && m.status !== filter) return false;
    if (!q) return true;
    // Search by topic, member name, title, agenda, or who it's with.
    return (
      (m.title || '').toLowerCase().includes(q) ||
      (m.topic || '').toLowerCase().includes(q) ||
      (m.agenda || '').toLowerCase().includes(q) ||
      (m.withName || '').toLowerCase().includes(q) ||
      (m.summary || '').toLowerCase().includes(q) ||
      (m.memberNames || []).some((n) => (n || '').toLowerCase().includes(q))
    );
  });

  const invalidate = () => qc.invalidateQueries({ queryKey: ['meetings'] });

  const saveMutation = useMutation({
    mutationFn: () => {
      const payload = {
        title: form.title.trim(),
        withName: form.withName.trim(),
        withContact: form.withContact.trim(),
        agenda: form.agenda.trim(),
        scheduledAt: new Date(form.scheduledAt).toISOString(),
        status: form.status,
      };
      return editingId ? api.meetings.update(editingId, payload) : api.meetings.create(payload);
    },
    onSuccess: () => { invalidate(); closeDialog(); },
    onError: (e: Error) => setFormError(e.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.meetings.delete(id),
    onSuccess: () => { invalidate(); setDeleteId(null); },
  });

  const openCreate = () => { setEditingId(null); setForm(EMPTY_FORM); setFormError(''); setDialogOpen(true); };
  const openEdit = (m: Meeting) => {
    setEditingId(m.id);
    setForm({
      title: m.title,
      withName: m.withName,
      withContact: m.withContact ?? '',
      scheduledAt: toLocalInput(m.scheduledAt),
      agenda: m.agenda ?? '',
      status: m.status,
    });
    setFormError('');
    setDialogOpen(true);
  };
  const closeDialog = () => { setDialogOpen(false); setEditingId(null); setForm(EMPTY_FORM); setFormError(''); };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    if (!form.title.trim() || !form.withName.trim() || !form.scheduledAt) {
      setFormError('Title, who it is with, and date/time are required.');
      return;
    }
    saveMutation.mutate();
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <CalendarClock className="w-6 h-6 text-teal-600" />
            Meetings
          </h1>
          <p className="text-sm text-slate-500 mt-1">{meetings.length} total · schedule and track your meetings</p>
        </div>
        <Button onClick={openCreate} className="rounded-full font-semibold px-5 shadow-sm hover:shadow-md transition-all duration-150">
          <Plus className="w-4 h-4 mr-1.5" />
          New Meeting
        </Button>
      </div>

      {/* Search by topic / member / title */}
      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by topic, member name, or title…"
          className="w-full h-10 pl-9 pr-3 rounded-full border border-slate-200 bg-white text-sm text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400 transition-all"
        />
      </div>

      {/* Status filter chips */}
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={`text-sm px-3.5 py-1.5 rounded-full border font-semibold transition-all duration-150 ${
              filter === f.key
                ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                : 'bg-white text-slate-600 border-slate-200 hover:border-teal-300 hover:text-teal-600'
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* List */}
      {isLoading ? (
        <div className="space-y-2">
          {[...Array(4)].map((_, i) => <div key={i} className="h-16 bg-white rounded-xl border border-slate-100 animate-pulse" />)}
        </div>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-center bg-white rounded-2xl border border-slate-100 shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-teal-50 flex items-center justify-center mb-4">
            <Inbox className="w-7 h-7 text-teal-400" />
          </div>
          <p className="text-base font-bold text-slate-700">No meetings {filter || search ? 'match your search' : 'yet'}</p>
          <p className="text-sm text-slate-400 mt-1">{filter || search ? 'Try a different topic or member name.' : 'Schedule one with the “New Meeting” button.'}</p>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-x-auto">
          <table className="w-full min-w-[760px] border-collapse">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/60">
                <th className="py-3 pl-5 pr-3 text-xs font-bold text-slate-400 uppercase tracking-wider text-left">Meeting</th>
                <th className="py-3 px-3 text-xs font-bold text-slate-400 uppercase tracking-wider text-left">With</th>
                <th className="w-52 py-3 px-3 text-xs font-bold text-slate-400 uppercase tracking-wider text-left">When</th>
                <th className="w-32 py-3 px-3 text-xs font-bold text-slate-400 uppercase tracking-wider text-left">Status</th>
                <th className="w-24 py-3 px-3 pr-5 text-xs font-bold text-slate-400 uppercase tracking-wider text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((m, i) => {
                const meta = STATUS_META[m.status];
                const when = new Date(m.scheduledAt);
                return (
                  <tr key={m.id} className={i < filtered.length - 1 ? 'border-b border-slate-100' : ''}>
                    <td className="py-4 pl-5 pr-3">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-semibold text-slate-800">{m.title}</p>
                        {m.source === 'MEETMIND' && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full text-violet-700 bg-violet-50 border border-violet-200">
                            <Sparkles className="w-2.5 h-2.5" /> MeetMind
                          </span>
                        )}
                      </div>
                      {m.agenda && <p className="text-xs text-slate-400 mt-0.5 line-clamp-1">{m.agenda}</p>}
                    </td>
                    <td className="py-4 px-3">
                      <span className="flex items-center gap-1.5 text-sm text-slate-700">
                        <User className="w-3.5 h-3.5 text-slate-400 shrink-0" /> {m.withName}
                      </span>
                      {m.withContact && (
                        <span className="flex items-center gap-1.5 text-xs text-slate-400 mt-0.5">
                          <Phone className="w-3 h-3 shrink-0" /> {m.withContact}
                        </span>
                      )}
                    </td>
                    <td className="py-4 px-3">
                      <span className="text-sm font-medium text-slate-700">
                        {when.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' })}
                      </span>
                      <span className="block text-xs text-slate-400">
                        {when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </td>
                    <td className="py-4 px-3">
                      <span className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full"
                        style={{ color: meta.color, backgroundColor: meta.bg, border: `1px solid ${meta.border}` }}>
                        {m.status === 'UPCOMING' ? <Clock className="w-3 h-3" /> : m.status === 'DONE' ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                        {meta.label}
                      </span>
                    </td>
                    <td className="py-4 px-3 pr-5">
                      <div className="flex items-center justify-end gap-1">
                        {m.source === 'MEETMIND' && (
                          <button onClick={() => navigate(`/meetings/${m.id}`)} title="View AI analysis"
                            className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-violet-600 hover:bg-violet-50 transition-colors">
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button onClick={() => openEdit(m)} title="Edit"
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => setDeleteId(m.id)} title="Delete"
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Create / Edit dialog */}
      <Dialog open={dialogOpen} onOpenChange={(o) => { if (!o) closeDialog(); }}>
        <DialogContent className="sm:max-w-lg rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-slate-900 font-bold">{editingId ? 'Edit Meeting' : 'New Meeting'}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4 mt-2">
            <div className="space-y-1.5">
              <Label className="text-slate-700 font-medium">Title <span className="text-red-500">*</span></Label>
              <Input placeholder="e.g. Product demo call" value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-slate-700 font-medium">With <span className="text-red-500">*</span></Label>
                <Input placeholder="Customer / lead name" value={form.withName}
                  onChange={(e) => setForm((f) => ({ ...f, withName: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label className="text-slate-700 font-medium">Contact <span className="text-slate-400 font-normal">(optional)</span></Label>
                <Input placeholder="Email or phone" value={form.withContact}
                  onChange={(e) => setForm((f) => ({ ...f, withContact: e.target.value }))} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-slate-700 font-medium">Date & time <span className="text-red-500">*</span></Label>
                <input type="datetime-local" value={form.scheduledAt}
                  onChange={(e) => setForm((f) => ({ ...f, scheduledAt: e.target.value }))}
                  className="w-full h-9 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-400 transition-all" />
              </div>
              <div className="space-y-1.5">
                <Label className="text-slate-700 font-medium">Status</Label>
                <Select value={form.status} onValueChange={(v) => setForm((f) => ({ ...f, status: v as MeetingStatus }))}>
                  <SelectTrigger className="rounded-lg border-slate-200 h-9"><SelectValue /></SelectTrigger>
                  <SelectContent className="rounded-xl">
                    <SelectItem value="UPCOMING">Upcoming</SelectItem>
                    <SelectItem value="DONE">Done</SelectItem>
                    <SelectItem value="CANCELLED">Cancelled</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-700 font-medium">Agenda / notes <span className="text-slate-400 font-normal">(optional)</span></Label>
              <Textarea rows={3} placeholder="What is this meeting about?" value={form.agenda}
                onChange={(e) => setForm((f) => ({ ...f, agenda: e.target.value }))} className="resize-none rounded-xl" />
            </div>
            {formError && <p className="text-sm text-red-600 animate-fade-in">{formError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeDialog} className="rounded-full">Cancel</Button>
              <Button type="submit" disabled={saveMutation.isPending} className="rounded-full font-semibold">
                {saveMutation.isPending ? 'Saving…' : editingId ? 'Save Changes' : 'Create Meeting'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete confirmation */}
      <Dialog open={!!deleteId} onOpenChange={(o) => { if (!o) setDeleteId(null); }}>
        <DialogContent className="sm:max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-slate-900 font-bold">Delete Meeting</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-slate-500">Are you sure you want to delete this meeting? This cannot be undone.</p>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDeleteId(null)} className="rounded-full">Cancel</Button>
            <Button onClick={() => deleteId && deleteMutation.mutate(deleteId)} disabled={deleteMutation.isPending}
              className="rounded-full font-semibold bg-red-500 hover:bg-red-600 border-red-500">
              {deleteMutation.isPending ? 'Deleting…' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* MeetMind AI analysis detail */}
      <Dialog open={!!detailMeeting} onOpenChange={(o) => { if (!o) setDetailMeeting(null); }}>
        <DialogContent className="sm:max-w-2xl rounded-2xl max-h-[85vh] overflow-y-auto">
          {detailMeeting && (
            <>
              <DialogHeader>
                <DialogTitle className="text-slate-900 font-bold flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-violet-600" />
                  {detailMeeting.title}
                </DialogTitle>
              </DialogHeader>
              <div className="space-y-4 mt-2 text-sm">
                <div className="flex flex-wrap gap-2">
                  {detailMeeting.priority && <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">⚡ {detailMeeting.priority}</span>}
                  {detailMeeting.topic && <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200">{detailMeeting.topic}</span>}
                  {detailMeeting.sentiment && <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">💬 {detailMeeting.sentiment}</span>}
                  {detailMeeting.durationEstimate && <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">⏱ {detailMeeting.durationEstimate}</span>}
                </div>

                <div className="flex items-start gap-2 text-slate-600">
                  <Users className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                  <span><b>{detailMeeting.membersCount ?? detailMeeting.memberNames?.length ?? 0} members:</b> {(detailMeeting.memberNames ?? []).join(', ') || '—'}</span>
                </div>

                {detailMeeting.summary && <Section label="Summary">{detailMeeting.summary}</Section>}

                {!!detailMeeting.actionItems?.length && (
                  <Section label="Action Items">
                    <ul className="list-disc pl-5 space-y-1">{detailMeeting.actionItems.map((a, i) => <li key={i}>{a}</li>)}</ul>
                  </Section>
                )}

                {!!detailMeeting.keyDecisions?.length && (
                  <Section label="Key Decisions">
                    <ul className="list-disc pl-5 space-y-1">{detailMeeting.keyDecisions.map((a, i) => <li key={i}>{a}</li>)}</ul>
                  </Section>
                )}

                {detailMeeting.mom && (
                  <Section label="Minutes of Meeting">
                    {detailMeeting.mom.agenda && <p className="mb-1"><b>Agenda:</b> {detailMeeting.mom.agenda}</p>}
                    {!!detailMeeting.mom.attendees?.length && <p className="mb-1"><b>Attendees:</b> {detailMeeting.mom.attendees.join(', ')}</p>}
                    {!!detailMeeting.mom.discussion_points?.length && <ul className="list-disc pl-5 space-y-1">{detailMeeting.mom.discussion_points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
                  </Section>
                )}

                {detailMeeting.conclusion && <Section label="Conclusion">{detailMeeting.conclusion}</Section>}

                {detailMeeting.screenshotUrl && (
                  <Section label="Generated App Preview">
                    <a href={detailMeeting.screenshotUrl} target="_blank" rel="noreferrer">
                      <img src={detailMeeting.screenshotUrl} alt="Generated app preview" className="w-full rounded-xl border border-slate-200 hover:opacity-90 transition" />
                    </a>
                  </Section>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
