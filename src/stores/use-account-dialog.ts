import { create } from 'zustand';

export type AccountDialogMode = 'login' | 'signup';
export const useAccountDialog = create<{ mode: AccountDialogMode | null }>(() => ({ mode: null }));
export const showAccountDialog = (mode: AccountDialogMode | null) => useAccountDialog.setState({ mode });
