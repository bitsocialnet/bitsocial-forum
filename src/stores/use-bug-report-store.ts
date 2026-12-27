import { create } from 'zustand';

export type Draft = { message: string; files: File[]; link: string; unconfirmed?: boolean };
const empty = (): Draft => ({ message: '', files: [], link: '' });

type ReportState = {
  draft: Draft;
  visible: boolean;
  updateDraft: (patch: Partial<Draft>) => void;
  clearDraft: () => void;
};

// Keep attachments in memory only, across dialog closes in this tab.
export const useBugReportStore = create<ReportState>((set) => ({
  draft: empty(),
  visible: false,
  updateDraft: (patch) => set(({ draft }) => ({ draft: { ...draft, ...patch } })),
  clearDraft: () => set({ draft: empty() }),
}));
