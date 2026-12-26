import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist'
// oxlint-disable-next-line import/default -- Vite 的 ?url 资源导入返回字符串
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import { RESUME_MAX_CHARS } from './ai'

GlobalWorkerOptions.workerSrc = workerUrl

interface PdfTextItem {
  str: string
  hasEOL?: boolean
}

function isTextItem(item: unknown): item is PdfTextItem {
  return typeof item === 'object' && item !== null && typeof (item as PdfTextItem).str === 'string'
}

/**
 * 提取 PDF 简历中的文本内容。
 * 仅支持文字型 PDF；扫描件（纯图片）提取结果为空，需要用户改用文字版 PDF。
 */
export async function extractPdfText(file: File): Promise<{ text: string; pages: number }> {
  const data = new Uint8Array(await file.arrayBuffer())
  const loadingTask = getDocument({
    data,
    useWorkerFetch: false,
    useWasm: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
  })
  try {
    const doc = await loadingTask.promise
    const pages: string[] = []
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber)
      const content = await page.getTextContent()
      let pageText = ''
      for (const item of content.items) {
        if (!isTextItem(item)) continue
        pageText += item.str
        if (item.hasEOL) {
          pageText += '\n'
        } else if (item.str && !/\s$/.test(item.str)) {
          pageText += ' '
        }
      }
      pages.push(pageText.trim())
      page.cleanup()
    }
    const text = pages
      .join('\n\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, RESUME_MAX_CHARS)
    return { text, pages: doc.numPages }
  } finally {
    await loadingTask.destroy()
  }
}
