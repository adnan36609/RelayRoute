export type WorkspaceRole = "MEMBER" | "ADMIN" | "OWNER";

export interface DashboardUser {
  id: string;
  name: string;
  email: string;
}

export interface WorkspaceOption {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
}

export interface DashboardLink {
  id: string;
  slug: string;
  destinationUrl: string;
  title: string | null;
  description: string | null;
  tags: string[];
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  expiresAt: string | null;
  isActive: boolean;
  clicksCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface ApiIssue {
  path: string;
  message: string;
}

export interface ApiErrorPayload {
  error?: string;
  issues?: ApiIssue[];
}

export function hasAdminRole(role: WorkspaceRole): boolean {
  return role === "ADMIN" || role === "OWNER";
}
