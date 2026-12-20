import { ExportFile } from '../../../core/models/common.model';

/** Starts the browser's download of a file the API returned. */
export function saveFile(f: ExportFile): void {
  const a = document.createElement('a');
  a.href = f.downloadUrl;
  a.download = f.fileName;
  a.click();
}
