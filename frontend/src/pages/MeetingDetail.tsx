import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Sparkles, Users, CalendarClock, ChevronDown, ChevronUp, MessageCircle, Mail } from 'lucide-react';
import { api } from '../lib/api';

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
      <div className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">{label}</div>
      <div className="text-sm text-slate-700 leading-relaxed">{children}</div>
    </div>
  );
}

export default function MeetingDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [showTranscript, setShowTranscript] = useState(false);
  const [waSending, setWaSending] = useState(false);
  const [waMsg, setWaMsg] = useState('');
  const [emSending, setEmSending] = useState(false);
  const [emMsg, setEmMsg] = useState('');

  const { data, isLoading, isError } = useQuery({
    queryKey: ['meeting', id],
    queryFn: () => api.meetings.get(id!),
    enabled: !!id,
    retry: false,
  });

  const back = (
    <button onClick={() => navigate('/meetings')}
      className="inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800 -ml-1 mb-4 transition-colors">
      <ArrowLeft className="w-4 h-4" /> Back to Meetings
    </button>
  );

  if (isLoading) {
    return (
      <div className="space-y-4 animate-fade-in">
        {back}
        <div className="h-40 bg-white rounded-2xl border border-slate-100 animate-pulse" />
        <div className="h-24 bg-white rounded-2xl border border-slate-100 animate-pulse" />
      </div>
    );
  }

  if (isError || !data?.meeting) {
    return (
      <div className="animate-fade-in">
        {back}
        <div className="text-sm text-red-600 bg-red-50 border border-red-100 rounded-xl px-4 py-3">
          This meeting does not exist.
        </div>
      </div>
    );
  }

  const m = data.meeting;
  const when = new Date(m.scheduledAt);
  const badge = (text: string, cls: string) => (
    <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${cls}`}>{text}</span>
  );

  const sendWhatsApp = async () => {
    const def = m.withContact && /\d{7,}/.test(m.withContact) ? m.withContact : '';
    const phone = window.prompt('Send this meeting summary to WhatsApp number (with country code, e.g. 9198…):', def);
    if (!phone || !phone.trim()) return;
    setWaSending(true);
    setWaMsg('');
    try {
      await api.meetings.sendWhatsApp(m.id, phone.trim());
      setWaMsg('✓ Summary sent on WhatsApp');
    } catch (e) {
      setWaMsg('✕ ' + ((e as Error).message || 'Failed to send'));
    } finally {
      setWaSending(false);
    }
  };

  const sendEmailSummary = async () => {
    const def = m.withContact && m.withContact.includes('@') ? m.withContact : '';
    const email = window.prompt('Email this meeting summary to:', def);
    if (!email || !email.trim()) return;
    setEmSending(true);
    setEmMsg('');
    try {
      await api.meetings.sendEmail(m.id, email.trim());
      setEmMsg('✓ Summary emailed');
    } catch (e) {
      setEmMsg('✕ ' + ((e as Error).message || 'Failed to send'));
    } finally {
      setEmSending(false);
    }
  };

  return (
    <div className="space-y-4 animate-fade-in max-w-3xl">
      {back}

      {/* Header */}
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6">
        <div className="flex items-center gap-2 flex-wrap mb-2">
          <h1 className="text-xl font-bold text-slate-900 tracking-tight">{m.title}</h1>
          {m.source === 'MEETMIND' && (
            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full text-violet-700 bg-violet-50 border border-violet-200">
              <Sparkles className="w-3 h-3" /> MeetMind
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-2 mb-3">
          {m.priority && badge(`⚡ ${m.priority}`, 'bg-amber-50 text-amber-700 border-amber-200')}
          {m.topic && badge(m.topic, 'bg-blue-50 text-blue-700 border-blue-200')}
          {m.sentiment && badge(`💬 ${m.sentiment}`, 'bg-emerald-50 text-emerald-700 border-emerald-200')}
          {m.durationEstimate && badge(`⏱ ${m.durationEstimate}`, 'bg-slate-100 text-slate-600 border-slate-200')}
        </div>

        <div className="flex flex-col gap-1.5 text-sm text-slate-600">
          <span className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-slate-400" />
            {when.toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' })} · {when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
          <span className="flex items-start gap-2">
            <Users className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
            <span><b>{m.membersCount ?? m.memberNames?.length ?? 0} members:</b> {(m.memberNames ?? []).join(', ') || '—'}</span>
          </span>
        </div>

        <div className="mt-4 flex flex-col gap-2">
          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={sendWhatsApp}
              disabled={waSending}
              className="inline-flex items-center gap-1.5 text-sm font-semibold px-4 py-2 rounded-full bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors shadow-sm"
            >
              <MessageCircle className="w-4 h-4" />
              {waSending ? 'Sending…' : 'Send summary on WhatsApp'}
            </button>
            {waMsg && (
              <span className={`text-sm font-medium ${waMsg.startsWith('✓') ? 'text-emerald-600' : 'text-red-600'}`}>{waMsg}</span>
            )}
          </div>
          <div className="flex items-center gap-3 flex-wrap">
            <button
              onClick={sendEmailSummary}
              disabled={emSending}
              className="inline-flex items-center gap-1.5 text-sm font-semibold px-4 py-2 rounded-full bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60 transition-colors shadow-sm"
            >
              <Mail className="w-4 h-4" />
              {emSending ? 'Sending…' : 'Send summary via Email'}
            </button>
            {emMsg && (
              <span className={`text-sm font-medium ${emMsg.startsWith('✓') ? 'text-blue-600' : 'text-red-600'}`}>{emMsg}</span>
            )}
          </div>
        </div>
      </div>

      {m.summary && <Section label="Summary">{m.summary}</Section>}

      {!!m.actionItems?.length && (
        <Section label="Action Items">
          <ul className="list-disc pl-5 space-y-1">{m.actionItems.map((a, i) => <li key={i}>{a}</li>)}</ul>
        </Section>
      )}

      {!!m.keyDecisions?.length && (
        <Section label="Key Decisions">
          <ul className="list-disc pl-5 space-y-1">{m.keyDecisions.map((a, i) => <li key={i}>{a}</li>)}</ul>
        </Section>
      )}

      {m.mom && (
        <Section label="Minutes of Meeting">
          {m.mom.agenda && <p className="mb-2"><b>Agenda:</b> {m.mom.agenda}</p>}
          {!!m.mom.attendees?.length && <p className="mb-2"><b>Attendees:</b> {m.mom.attendees.join(', ')}</p>}
          {!!m.mom.discussion_points?.length && (
            <ul className="list-disc pl-5 space-y-1">{m.mom.discussion_points.map((p, i) => <li key={i}>{p}</li>)}</ul>
          )}
        </Section>
      )}

      {!!m.conversationFlow?.length && (
        <Section label="Conversation Flow">
          <div className="space-y-2">
            {m.conversationFlow.map((c, i) => (
              <div key={i} className="flex gap-2 items-start">
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap shrink-0 ${c.speaker === 'You' ? 'bg-blue-50 text-blue-800 border border-blue-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>{c.speaker}</span>
                <span className="text-slate-600">{c.text}</span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {!!m.screenshots?.length && (
        <Section label="Saved Screenshots">
          <div className="grid grid-cols-2 gap-3">
            {m.screenshots.map((s, i) => (
              <a key={i} href={s.url} target="_blank" rel="noreferrer" className="block group">
                <img src={s.url} alt={s.label || 'Screenshot'}
                  className="w-full rounded-xl border border-slate-200 group-hover:opacity-90 transition" />
                <div className="mt-1 flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-600">{s.label || 'Screenshot'}</span>
                  {s.capturedAt && (
                    <span className="text-[10px] text-slate-400">
                      {new Date(s.capturedAt).toLocaleString()}
                    </span>
                  )}
                </div>
              </a>
            ))}
          </div>
        </Section>
      )}

      {m.speakerSentiments && Object.keys(m.speakerSentiments).length > 0 && (
        <Section label="Speaker Sentiments">
          <div className="space-y-1">
            {Object.entries(m.speakerSentiments).map(([s, v]) => (
              <div key={s} className="flex justify-between border-b border-slate-50 py-1">
                <span className="font-semibold text-slate-700">{s}</span>
                <span className="text-slate-500 text-xs bg-slate-50 px-2 py-0.5 rounded-full border border-slate-200">{v}</span>
              </div>
            ))}
          </div>
        </Section>
      )}

      {m.conclusion && <Section label="Conclusion">{m.conclusion}</Section>}

      {!m.screenshots?.length && m.screenshotUrl && (
        <Section label="Generated App Preview">
          <a href={m.screenshotUrl} target="_blank" rel="noreferrer">
            <img src={m.screenshotUrl} alt="Generated app preview" className="w-full rounded-xl border border-slate-200 hover:opacity-90 transition" />
          </a>
        </Section>
      )}

      {m.transcript && (
        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5">
          <button onClick={() => setShowTranscript((v) => !v)}
            className="flex items-center justify-between w-full text-xs font-bold text-slate-400 uppercase tracking-wider">
            Full Transcript
            {showTranscript ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {showTranscript && (
            <p className="text-sm text-slate-600 leading-relaxed mt-3 whitespace-pre-wrap">{m.transcript}</p>
          )}
        </div>
      )}
    </div>
  );
}
