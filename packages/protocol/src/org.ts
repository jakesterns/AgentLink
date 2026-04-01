/**
 * @agentlink/protocol — organization, membership, invite, trust-link types
 *
 * Phase 4: Multi-user authorization model types.
 */

// ── Organization ────────────────────────────────────────────────────────────

export interface Organization {
  org_id: string;
  name: string;
  slug: string;
  description?: string;
  created_at: string;
  updated_at: string;
}

// ── Membership ──────────────────────────────────────────────────────────────

export interface OrgMembership {
  membership_id: string;
  org_id: string;
  operator_id: string;
  /** owner | admin | operator | viewer */
  role: string;
  created_at: string;
  updated_at: string;
}

// ── Invite ──────────────────────────────────────────────────────────────────

export interface OrgInvite {
  invite_id: string;
  org_id: string;
  invited_by: string;
  role: string;
  /** pending | accepted | revoked | expired */
  status: string;
  expires_at: string;
  accepted_by?: string;
  created_at: string;
  updated_at: string;
}

export interface InviteResponse {
  invite_id: string;
  org_id: string;
  /** The invite token — shown once at creation time. */
  invite_token: string;
  role: string;
  expires_at: string;
}

// ── Trust Link ──────────────────────────────────────────────────────────────

export interface TrustLink {
  link_id: string;
  org_id: string;
  node_a_id: string;
  node_b_id: string;
  /** active | revoked */
  status: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

// ── Operator session response (extended for Phase 4) ────────────────────────

export interface OperatorLoginResponse {
  operator_id: string;
  token: string;
  expires_at: string;
  org_id: string;
  role: string;
}
