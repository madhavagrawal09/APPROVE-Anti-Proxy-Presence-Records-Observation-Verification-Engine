export type EvidenceBridge = {
  enrollmentKey(scope: string): Promise<string>;
  sign(scope: string, challenge: string): Promise<string>;
  scan(company: number, stillActive: () => boolean): Promise<string>;
  stop(): Promise<void>;
};

// Web and Expo Go keep the existing QR-only flow.
export const evidenceBridge: EvidenceBridge | null = null;
