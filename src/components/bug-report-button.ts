import '../lib/bug-report-log';
import i18next from 'i18next';
let loading = false;
export async function openBugReport() {
  if (loading) return;
  loading = true;
  try {
    const { openDialog } = await import('./bug-report-modal');
    openDialog();
  } catch {
    window.alert(i18next.t('footer.reportBugError'));
  } finally {
    loading = false;
  }
}
