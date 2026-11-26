export type Role = 'ADMIN' | 'AGENT';
export type TicketStatus = 'NEW' | 'PROCESSING' | 'OPEN' | 'RESOLVED' | 'CLOSED';
export type TicketCategory = 'GENERAL_QUESTION' | 'TECHNICAL_QUESTION' | 'REFUND_REQUEST';
export type TicketSource = 'EMAIL' | 'MANUAL' | 'WHATSAPP';
export type TicketPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type TicketType = 'LEAD' | 'REPORT' | 'GENERAL';
export type Product = 'SAHAYAK' | 'SANGAM' | 'SANCHAY' | 'SUGAM' | 'SYNAPSE';

export interface Team {
  id: string;
  name: string;
  category: TicketCategory;
  product: Product;
  members: { id: string; name: string; email: string; role: Role }[];
  createdAt: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  phone: string | null;
  teamId: string | null;
  createdAt: string;
}

export interface Attachment {
  filename: string;
  url: string;
  mimeType: string;
  size: number;
}

export interface Reply {
  id: string;
  body: string;
  isAI: boolean;
  isInternal: boolean;
  sentViaEmail: boolean;
  sentViaWhatsApp: boolean;
  attachments?: Attachment[] | null;
  createdAt: string;
  author: { id: string; name: string } | null;
}

export interface Ticket {
  id: string;
  number: number;
  subject: string;
  body: string;
  status: TicketStatus;
  category: TicketCategory;
  fromEmail: string;
  fromName: string;
  summary: string | null;
  suggestedReply: string | null;
  aiClassified: boolean;
  aiResolved: boolean;
  source: TicketSource;
  priority: TicketPriority;
  type: TicketType;
  fromPhone: string | null;
  product: Product | null;
  detectedLanguage: string | null;
  detectedLanguageName: string | null;
  translatedSubject: string | null;
  translatedBody: string | null;
  assignedTo: { id: string; name: string; email: string } | null;
  teamId: string | null;
  team: { id: string; name: string } | null;
  replies?: Reply[];
  _count?: { replies: number };
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeBaseEntry {
  id: string;
  title: string;
  content: string;
  category: string;
  createdAt: string;
  updatedAt: string;
}

export type MeetingStatus = 'UPCOMING' | 'DONE' | 'CANCELLED';

export interface Meeting {
  id: string;
  title: string;
  scheduledAt: string;
  withName: string;
  withContact: string | null;
  agenda: string | null;
  status: MeetingStatus;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;

  // MeetMind AI analysis (present when source === 'MEETMIND')
  source?: string | null;
  summary?: string | null;
  topic?: string | null;
  priority?: string | null;
  sentiment?: string | null;
  conclusion?: string | null;
  durationEstimate?: string | null;
  actionItems?: string[] | null;
  keyDecisions?: string[] | null;
  mom?: { agenda?: string; attendees?: string[]; discussion_points?: string[] } | null;
  conversationFlow?: Array<{ speaker: string; text: string }> | null;
  speakerSentiments?: Record<string, string> | null;
  membersCount?: number | null;
  memberNames?: string[] | null;
  transcript?: string | null;
  screenshotUrl?: string | null;
  screenshots?: Array<{ url: string; filename?: string; label?: string; capturedAt?: string }> | null;
}

export interface DashboardStats {
  total: number;
  new: number;
  processing: number;
  open: number;
  resolved: number;
  closed: number;
  byCategory: Array<{ category: TicketCategory; _count: { id: number } }>;
  recent: Ticket[];
  aiResolved: number;
  aiReplies: number;
  aiResolutionRate: number;
  leads: number;
  reports: number;
}
