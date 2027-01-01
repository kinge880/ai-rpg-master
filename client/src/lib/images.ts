const loaded = new Set<string>();

export const isImageLoaded = (url?: string): boolean => Boolean(url && loaded.has(url));

/** Baixa e decodifica antes de mostrar, para a imagem entrar junto com o resto da cena. */
export async function preloadImage(url: string): Promise<void> {
  if (loaded.has(url)) return;
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    loaded.add(url);
  } catch {
    // A tela mostra a ilustração da história no lugar.
  }
}
