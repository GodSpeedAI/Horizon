/**
 * The queue between the bridge and Horizon's Decide view (#146). A generated app can only add a request here.
 * Nothing in this module (or the bridge) can run an action: Decide shows each entry as a card and a person decides.
 */
export interface AppProposal {
  readonly proposal_id: string;
  readonly app_id: string;
  readonly mount_id: string;
  readonly action: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly rationale: string | null;
  readonly requested_at: string;
  readonly status: "pending";
}

export class ProposalQueue {
  readonly max: number;
  private readonly items: AppProposal[] = [];
  constructor(max = 25) {
    this.max = max;
  }
  /** False when the queue is full or the id is already queued: the proposal is dropped, never evicting an older one. */
  add(p: AppProposal): boolean {
    if (this.items.length >= this.max) return false;
    if (this.items.some((q) => q.proposal_id === p.proposal_id)) return false;
    this.items.push(Object.freeze({ ...p }));
    return true;
  }
  pending(): readonly AppProposal[] {
    return this.items.slice();
  }
  /** Removes a proposal once a person has decided it in Decide. */
  take(proposalId: string): AppProposal | undefined {
    const i = this.items.findIndex((q) => q.proposal_id === proposalId);
    return i < 0 ? undefined : this.items.splice(i, 1)[0];
  }
}
