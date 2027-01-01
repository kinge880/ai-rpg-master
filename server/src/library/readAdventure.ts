const MIN_TEXT = 200;
const MAX_PAGES = 400;

/** Texto de uma aventura enviada pelo anfitrião. O PDF é lido aqui mesmo, sem passar por serviço de fora. */
export async function readAdventure(body: unknown): Promise<string> {
  let text: string;
  if (Buffer.isBuffer(body)) {
    const { getDocumentProxy, extractText } = await import('unpdf');
    let pages: string[];
    try {
      const doc = await getDocumentProxy(new Uint8Array(body));
      if (doc.numPages > MAX_PAGES) throw new RangeError();
      pages = (await extractText(doc, { mergePages: false })).text;
    } catch (err) {
      throw new Error(err instanceof RangeError ? `Este PDF tem mais de ${MAX_PAGES} páginas. Envie só a parte da aventura.` : 'Não foi possível abrir este PDF. Ele pode estar protegido ou danificado.');
    }
    text = pages.join('\n\n');
    if (text.replace(/\s/g, '').length < MIN_TEXT) throw new Error('Este PDF só tem imagens, sem texto para ler. Use uma versão com texto selecionável, ou cole o texto em um arquivo .txt.');
  } else {
    text = String((body as { text?: unknown } | undefined)?.text ?? '');
  }
  text = text.replace(/\u0000/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < MIN_TEXT) throw new Error('O arquivo tem pouco texto para virar uma aventura.');
  return text;
}
