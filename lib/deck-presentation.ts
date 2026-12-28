import PptxGenJS from 'pptxgenjs';
import { deckPptx } from './deck-pptx';
import { saveFile } from './dataset-download';
import type { ResolvedDeck } from './report-types';

/** Without the logo the presentation is still complete. */
async function logo(): Promise<{ data: string } | null> {
  try {
    const response = await fetch('/leadwalnut.png'); if (!response.ok) return null; const image = await response.blob();
    return await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve({ data: String(reader.result) }); reader.onerror = () => reject(reader.error); reader.readAsDataURL(image); });
  } catch { return null; }
}
/** The PowerPoint file of an answer, prepared and saved in the browser. Loaded only when somebody asks for it. */
export async function savePresentation(deck: ResolvedDeck, name: string) {
  saveFile(await deckPptx(new PptxGenJS(), deck, await logo()).write({ outputType: 'blob' }) as Blob, name);
}
