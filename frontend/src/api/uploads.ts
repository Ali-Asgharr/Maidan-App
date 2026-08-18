import { apiRequest } from '@/api/client';
import type { ImportResult, ImportType } from '@/lib/types/upload';

export function uploadImport(input: { type: ImportType; files: File[]; dryRun: boolean }) {
  const formData = new FormData();
  formData.append('type', input.type);
  formData.append('dryRun', String(input.dryRun));
  for (const file of input.files) {
    formData.append('files', file);
  }

  return apiRequest<{ success: true; data: ImportResult }>('/admin/upload', {
    method: 'POST',
    body: formData,
  });
}
