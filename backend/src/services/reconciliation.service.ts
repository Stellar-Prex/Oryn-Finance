export interface ChainEventRecord {
  eventId: string;
  account: string;
  onChainBalance: string;
  ledger: number;
}

export interface DbAccountState {
  account: string;
  dbBalance: string;
  lastProcessedEventId?: string;
}

export interface DiscrepancyRecord {
  id: string;
  account: string;
  kind: 'MISSING_EVENT' | 'DUPLICATE_EVENT' | 'BALANCE_MISMATCH';
  onChainBalance?: string;
  dbBalance?: string;
  detectedAt: number;
  resolved: boolean;
  resolutionNote?: string;
}

/**
 * Idempotent Database-to-Blockchain Reconciliation Engine.
 * Compares off-chain DB state against on-chain contract events/balances,
 * detects missing/duplicate events and balance mismatches, and logs
 * operator-resolvable discrepancies.
 */
export class ReconciliationEngine {
  private readonly discrepancies = new Map<string, DiscrepancyRecord>();
  private readonly seenEvents = new Set<string>();
  private readonly auditLog: string[] = [];

  reconcile(
    chainEvents: ChainEventRecord[],
    dbStates: DbAccountState[],
    now: number = Date.now(),
  ): DiscrepancyRecord[] {
    const dbByAccount = new Map(dbStates.map((s) => [s.account, s]));
    const detected: DiscrepancyRecord[] = [];

    for (const ev of chainEvents) {
      if (this.seenEvents.has(ev.eventId)) {
        const rec = this.upsertDiscrepancy({
          id: `dup:${ev.eventId}`,
          account: ev.account,
          kind: 'DUPLICATE_EVENT',
          detectedAt: now,
          resolved: false,
        });
        detected.push(rec);
        continue;
      }
      this.seenEvents.add(ev.eventId);

      const db = dbByAccount.get(ev.account);
      if (!db) {
        const rec = this.upsertDiscrepancy({
          id: `missing:${ev.eventId}`,
          account: ev.account,
          kind: 'MISSING_EVENT',
          onChainBalance: ev.onChainBalance,
          detectedAt: now,
          resolved: false,
        });
        detected.push(rec);
        continue;
      }

      if (db.dbBalance !== ev.onChainBalance) {
        const rec = this.upsertDiscrepancy({
          id: `mismatch:${ev.account}:${ev.ledger}`,
          account: ev.account,
          kind: 'BALANCE_MISMATCH',
          onChainBalance: ev.onChainBalance,
          dbBalance: db.dbBalance,
          detectedAt: now,
          resolved: false,
        });
        detected.push(rec);
      }
    }

    return detected;
  }

  resolveDiscrepancy(id: string, note: string): DiscrepancyRecord | null {
    const existing = this.discrepancies.get(id);
    if (!existing) return null;
    existing.resolved = true;
    existing.resolutionNote = note;
    this.auditLog.push(`[RESOLVED] ${id}: ${note}`);
    return existing;
  }

  getUnresolved(): DiscrepancyRecord[] {
    return Array.from(this.discrepancies.values()).filter((d) => !d.resolved);
  }

  getAuditLog(): readonly string[] {
    return this.auditLog;
  }

  private upsertDiscrepancy(rec: DiscrepancyRecord): DiscrepancyRecord {
    const existing = this.discrepancies.get(rec.id);
    if (existing) return existing;
    this.discrepancies.set(rec.id, rec);
    this.auditLog.push(`[DETECTED] ${rec.kind} (${rec.id}) for ${rec.account}`);
    return rec;
  }
}
