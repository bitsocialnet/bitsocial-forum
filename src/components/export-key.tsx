import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { exportBareKey } from '../stores/forge-account';
import { Button } from './button';

export function ExportKey({ accountId }: { accountId: string }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  function download() {
    try {
      const url = URL.createObjectURL(new Blob([exportBareKey(accountId)], { type: 'text/plain' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'bitsocial-account-key.txt';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  return (
    <div className='grid justify-items-start gap-2 text-sm'>
      <p className='text-muted-foreground'>{t('auth.backupNote')}</p>
      <Button variant='outline' size='sm' type='button' onClick={download}>
        {t('auth.export')}
      </Button>
      {failed && <p role='alert'>{t('auth.exportFailed')}</p>}
    </div>
  );
}
