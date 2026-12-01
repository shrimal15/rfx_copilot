import { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  Download,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Trash2,
} from 'lucide-react';
import type { AttachmentDoc } from '../types/rfx';
import { formatFileSize } from '../utils/formatters';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface AttachmentPreviewProps {
  attachment: AttachmentDoc;
  onRemove?: () => void;
  removing?: boolean;
  compact?: boolean;
}

interface ParsedSheet {
  name: string;
  rows: string[][];
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function PdfCanvasViewer({
  dataBase64,
  fileName,
}: {
  dataBase64: string;
  fileName: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pageCount, setPageCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [pdfError, setPdfError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    const container = containerRef.current;
    if (container) container.innerHTML = '';

    setLoading(true);
    setPdfError(null);
    setPageCount(null);

    (async () => {
      try {
        const bytes = base64ToUint8Array(dataBase64);
        loadingTask = pdfjsLib.getDocument({ data: bytes });
        const pdf = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        setPageCount(pdf.numPages);
        setLoading(false);

        const targetWidth = Math.min(
          Math.max((container?.clientWidth || 720) - 24, 320),
          880
        );
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
          if (cancelled || !container) break;
          const page = await pdf.getPage(pageNum);
          if (cancelled || !container) break;

          const baseViewport = page.getViewport({ scale: 1 });
          const cssScale = targetWidth / baseViewport.width;
          const viewport = page.getViewport({ scale: cssScale });

          const wrapper = document.createElement('div');
          wrapper.className =
            'bg-white border border-slate-200 rounded overflow-hidden shadow-xs';

          const caption = document.createElement('div');
          caption.className =
            'px-3 py-1.5 bg-slate-100 border-b border-slate-200 text-[11px] font-mono text-slate-600 flex items-center justify-between';
          caption.textContent = `Page ${pageNum} of ${pdf.numPages}`;
          wrapper.appendChild(caption);

          const canvasWrap = document.createElement('div');
          canvasWrap.className = 'p-2 flex justify-center bg-slate-50';

          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
          canvas.className = 'block max-w-full h-auto bg-white';
          canvas.setAttribute('aria-label', `${fileName} — Page ${pageNum}`);

          const ctx = canvas.getContext('2d');
          if (ctx) {
            await page.render({
              canvasContext: ctx,
              canvas,
              viewport: page.getViewport({ scale: cssScale * dpr }),
            }).promise;
          }

          canvasWrap.appendChild(canvas);
          wrapper.appendChild(canvasWrap);
          if (!cancelled && container) {
            container.appendChild(wrapper);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setLoading(false);
          setPdfError(
            err instanceof Error ? err.message : 'Unable to render PDF pages.'
          );
        }
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) {
        loadingTask.destroy().catch(() => {});
      }
      if (container) container.innerHTML = '';
    };
  }, [dataBase64, fileName]);

  return (
    <div className="space-y-2.5">
      {loading && (
        <div className="px-3.5 py-6 bg-slate-50 border border-slate-200 rounded text-xs text-slate-500 text-center font-mono">
          Rendering PDF pages...
        </div>
      )}
      {pdfError && (
        <div className="px-3.5 py-3 bg-red-50 border border-red-200 rounded text-xs text-red-800">
          Could not render PDF inline ({pdfError}). Use &ldquo;Download original&rdquo; above to view the file.
        </div>
      )}
      {pageCount !== null && !pdfError && (
        <div className="text-[11px] font-mono text-slate-500">
          {pageCount} page{pageCount === 1 ? '' : 's'} rendered
        </div>
      )}
      <div
        ref={containerRef}
        className="space-y-3 max-h-[640px] overflow-y-auto bg-slate-100 border border-slate-200 rounded p-3"
      />
    </div>
  );
}

export function AttachmentPreview({
  attachment,
  onRemove,
  removing = false,
  compact = false,
}: AttachmentPreviewProps) {
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [wordText, setWordText] = useState<string | null>(null);
  const [wordError, setWordError] = useState<string | null>(null);

  const blobUrl = useMemo(() => {
    try {
      const bytes = base64ToUint8Array(attachment.dataBase64);
      const blob = new Blob([bytes.buffer as ArrayBuffer], {
        type: attachment.mimeType || 'application/octet-stream',
      });
      return URL.createObjectURL(blob);
    } catch {
      return null;
    }
  }, [attachment.dataBase64, attachment.mimeType]);

  useEffect(() => {
    return () => {
      if (blobUrl) {
        URL.revokeObjectURL(blobUrl);
      }
    };
  }, [blobUrl]);

  const excelSheets = useMemo<ParsedSheet[]>(() => {
    if (attachment.kind !== 'excel') return [];
    try {
      const wb = XLSX.read(attachment.dataBase64, { type: 'base64' });
      return wb.SheetNames.map((name) => {
        const sheet = wb.Sheets[name];
        const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
          header: 1,
          defval: '',
        });
        const rows = rawRows.map((row) =>
          (row || []).map((cell) =>
            cell === null || cell === undefined ? '' : String(cell)
          )
        );
        return { name, rows };
      });
    } catch {
      return [];
    }
  }, [attachment.dataBase64, attachment.kind]);

  const plainTextContent = useMemo(() => {
    if (attachment.kind !== 'text') return '';
    try {
      const bytes = base64ToUint8Array(attachment.dataBase64);
      return new TextDecoder('utf-8').decode(bytes);
    } catch {
      return 'Unable to decode text file.';
    }
  }, [attachment.dataBase64, attachment.kind]);

  useEffect(() => {
    if (attachment.kind !== 'word') {
      setWordText(null);
      setWordError(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const bytes = base64ToUint8Array(attachment.dataBase64);
        const result = await mammoth.extractRawText({
          arrayBuffer: bytes.buffer as ArrayBuffer,
        });
        if (!cancelled) {
          setWordText(result.value || '(Empty Word document)');
          setWordError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setWordError(
            err instanceof Error
              ? err.message
              : 'Could not extract text from Word document.'
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [attachment.dataBase64, attachment.kind]);

  const KindIcon =
    attachment.kind === 'excel'
      ? FileSpreadsheet
      : attachment.kind === 'image'
        ? ImageIcon
        : attachment.kind === 'pdf' ||
            attachment.kind === 'word' ||
            attachment.kind === 'text'
          ? FileText
          : FileIcon;

  return (
    <div className="border border-slate-200 rounded-md bg-white overflow-hidden">
      <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 bg-slate-50 border-b border-slate-200">
        <div className="flex items-center gap-2.5 min-w-0">
          <KindIcon className="w-4 h-4 text-slate-500 shrink-0" />
          <span className="text-sm font-medium text-slate-900 truncate">
            {attachment.fileName}
          </span>
          <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
            · {attachment.kind.toUpperCase()} · {formatFileSize(attachment.sizeBytes)}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {blobUrl && (
            <a
              href={blobUrl}
              download={attachment.fileName}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Download original
            </a>
          )}
          {!compact && onRemove && (
            <button
              type="button"
              onClick={onRemove}
              disabled={removing}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-red-700 bg-white border border-slate-300 hover:border-red-300 hover:bg-red-50 rounded whitespace-nowrap shrink-0 disabled:opacity-50"
              title={`Remove ${attachment.fileName}`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {removing ? 'Removing...' : 'Remove'}
            </button>
          )}
        </div>
      </div>

      <div className={compact ? 'p-2.5' : 'p-3.5'}>
        {attachment.kind === 'image' && blobUrl && (
          <div className="bg-slate-100 border border-slate-200 rounded p-2 flex justify-center">
            <img
              src={blobUrl}
              alt={attachment.fileName}
              referrerPolicy="no-referrer"
              className="max-h-[480px] w-auto object-contain rounded"
            />
          </div>
        )}

        {attachment.kind === 'pdf' && (
          <PdfCanvasViewer
            dataBase64={attachment.dataBase64}
            fileName={attachment.fileName}
          />
        )}

        {attachment.kind === 'excel' && (
          <div>
            {excelSheets.length === 0 ? (
              <p className="text-xs text-slate-500">
                No readable sheets found in workbook.
              </p>
            ) : (
              <>
                {excelSheets.length > 1 && (
                  <div className="flex items-center gap-1.5 mb-3 overflow-x-auto pb-1">
                    {excelSheets.map((s, idx) => (
                      <button
                        key={s.name}
                        type="button"
                        onClick={() => setActiveSheetIdx(idx)}
                        className={`px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap shrink-0 transition-colors ${
                          activeSheetIdx === idx
                            ? 'bg-blue-700 text-white border-blue-700'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {s.name}
                      </button>
                    ))}
                  </div>
                )}
                {(() => {
                  const sheet = excelSheets[activeSheetIdx] || excelSheets[0];
                  const maxCols = sheet.rows.reduce(
                    (max, row) => Math.max(max, row.length),
                    0
                  );
                  if (sheet.rows.length === 0 || maxCols === 0) {
                    return (
                      <p className="text-xs text-slate-500">
                        Sheet &ldquo;{sheet.name}&rdquo; is empty.
                      </p>
                    );
                  }
                  return (
                    <div className="overflow-x-auto border border-slate-200 rounded max-h-[440px]">
                      <table className="min-w-full border-collapse text-xs">
                        <thead className="bg-slate-50 sticky top-0">
                          <tr>
                            <th className="px-2.5 py-2 text-left font-mono text-slate-400 border-b border-r border-slate-200 w-10">
                              #
                            </th>
                            {(sheet.rows[0] || []).map((cell, cIdx) => (
                              <th
                                key={cIdx}
                                className="px-2.5 py-2 text-left font-semibold text-slate-700 border-b border-r border-slate-200 whitespace-nowrap"
                              >
                                {cell || `Col ${cIdx + 1}`}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {sheet.rows.slice(1).map((row, rIdx) => (
                            <tr
                              key={rIdx}
                              className="hover:bg-slate-50 border-b border-slate-100 last:border-b-0"
                            >
                              <td className="px-2.5 py-1.5 font-mono text-slate-400 border-r border-slate-200 tabular-nums">
                                {rIdx + 2}
                              </td>
                              {Array.from({ length: maxCols }).map((_, cIdx) => (
                                <td
                                  key={cIdx}
                                  className="px-2.5 py-1.5 text-slate-800 border-r border-slate-100 last:border-r-0 font-mono tabular-nums whitespace-nowrap"
                                >
                                  {row[cIdx] ?? ''}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </>
            )}
          </div>
        )}

        {attachment.kind === 'word' && (
          <div className="bg-slate-50 border border-slate-200 rounded p-4 max-h-[420px] overflow-y-auto">
            {wordError ? (
              <p className="text-xs text-red-700">
                Could not extract Word text ({wordError}). Use &ldquo;Download original&rdquo; above to inspect the original file.
              </p>
            ) : wordText === null ? (
              <p className="text-xs text-slate-500">
                Extracting Word document text...
              </p>
            ) : (
              <pre className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800 font-sans">
                {wordText}
              </pre>
            )}
          </div>
        )}

        {attachment.kind === 'text' && (
          <div className="bg-slate-50 border border-slate-200 rounded p-4 max-h-[420px] overflow-y-auto">
            <pre className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800 font-mono">
              {plainTextContent}
            </pre>
          </div>
        )}

        {attachment.kind === 'other' && (
          <p className="text-xs text-slate-600">
            Inline preview is not supported for this file format. Use &ldquo;Download original&rdquo; above to open locally.
          </p>
        )}
      </div>
    </div>
  );
}
