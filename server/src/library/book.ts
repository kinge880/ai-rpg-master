import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import type { Character, GameEvent } from '@rpg/shared';
import type { GameDatabase } from '../db/database.js';
import { playersFirst } from '../play/autoTurn.js';
import { imageKind, readMedia } from './coverFile.js';

// O pdfkit não embute as fontes woff2 da tela; estas são as mesmas, em TTF. Vale a partir de src e de dist.
const fontFile = (name: string) => fileURLToPath(new URL(`../../assets/fontes/${name}.ttf`, import.meta.url));
const FONT = { text: 'text', italic: 'italic', bold: 'bold', title: 'title' } as const;
const INK = '#1f1a14';
const SOFT = '#6b6255';
const ACCENT = '#8a5a14';
const PAGE = { width: 419.53, height: 595.28 }; // A5
const MARGIN = { top: 56, bottom: 60, left: 50, right: 50 };
export const MAX_EVENTS = 20_000;

/** As fontes do livro só têm letras latinas: emoji e marcas de Markdown sairiam como quadrados. */
const clean = (s: string) =>
  s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#{1,4} /gm, '').replace(/[^\n\u0020-\u024f\u2010-\u2026\u20ac]/g, '').replace(/[ \t]+/g, ' ').trim();

const momentOf = (e: GameEvent): string | undefined => {
  const card = e.metadata?.card;
  const detail = clean(String(e.metadata?.detail ?? ''));
  if (card === 'quest_done') return `Missão concluída: ${clean(e.content.replace(/^[^:]+: /, ''))}`;
  if (card === 'level_up') return detail ? `${clean(e.content)} ${detail}` : clean(e.content);
  if (card === 'fight') return clean(e.content);
  if (e.type === 'roll_result' && e.metadata?.die === 'd20' && (e.metadata.natural === 20 || e.metadata.natural === 1)) {
    return `${clean(e.actorName ?? 'Alguém')} tirou ${e.metadata.natural} no dado${e.metadata.reason ? `: ${clean(String(e.metadata.reason))}` : ''}.`;
  }
  return undefined;
};

/** A campanha em formato de livro de bolso, com o que foi público na mesa: nada de sussurro, ação secreta ou plano do Mestre. */
export async function renderBook(db: GameDatabase, campaignId: string, files: { mediaDir?: string; coverUrl?: string }): Promise<Buffer> {
  const campaign = db.getCampaignById(campaignId)!;
  const heroes = playersFirst(db.listCharacters(campaignId));
  const ending = db.getEnding(campaignId);
  const marks = db.listBookMarks(campaignId);
  const events = db.listEvents(campaignId, MAX_EVENTS).filter((e) => e.visibility === 'public');
  const picture = (url?: string) => {
    const bytes = readMedia(url, files.mediaDir);
    const kind = bytes && imageKind(bytes);
    return kind === 'png' || kind === 'jpg' ? bytes : undefined;
  };

  const doc = new PDFDocument({ size: [PAGE.width, PAGE.height], margins: MARGIN, bufferPages: true, info: { Title: campaign.title, Creator: 'AI RPG Master' } });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.registerFont(FONT.text, fontFile('literata'));
  doc.registerFont(FONT.italic, fontFile('literata-italico'));
  doc.registerFont(FONT.bold, fontFile('literata-negrito'));
  doc.registerFont(FONT.title, fontFile('grenze'));
  const inner = PAGE.width - MARGIN.left - MARGIN.right;
  const room = () => PAGE.height - MARGIN.bottom - doc.y;
  const need = (height: number) => {
    if (room() < height) doc.addPage();
  };
  const drawPicture = (bytes: Buffer, height: number) => {
    need(height + 12);
    const y = doc.y;
    try {
      doc.save().roundedRect(MARGIN.left, y, inner, height, 4).clip();
      doc.image(bytes, MARGIN.left, y, { cover: [inner, height], align: 'center', valign: 'center' });
      doc.restore();
      doc.x = MARGIN.left;
      doc.y = y + height + 14;
    } catch {
      // Imagem danificada não impede o livro.
      doc.restore();
      doc.y = y;
    }
  };
  const chapter = (title: string) => {
    if (doc.y > MARGIN.top + 1) {
      if (room() < 180) doc.addPage();
      else doc.moveDown(1.6);
    }
    doc.font(FONT.title).fontSize(20).fillColor(ACCENT).text(clean(title), MARGIN.left, doc.y, { width: inner, lineGap: -2 });
    doc.moveDown(0.5);
  };
  const paragraphs = (text: string) => {
    for (const p of clean(text).split(/\n+/).filter((l) => l.trim())) {
      need(30);
      doc.font(FONT.text).fontSize(10.5).fillColor(INK).text(p.trim(), MARGIN.left, doc.y, { width: inner, lineGap: 2.5, paragraphGap: 6 });
    }
  };

  // Capa
  const cover = picture(files.coverUrl) ?? picture(marks.find((m) => m.image)?.image) ?? picture(campaign.sceneImageUrl);
  if (cover) {
    try {
      doc.image(cover, 0, 0, { cover: [PAGE.width, PAGE.height * 0.62], align: 'center', valign: 'center' });
    } catch {
      // segue sem capa ilustrada
    }
  }
  doc.rect(0, cover ? PAGE.height * 0.62 : 0, PAGE.width, PAGE.height).fill('#17130d');
  doc.font(FONT.title).fontSize(34).fillColor('#f3d9a4').text(clean(campaign.title), MARGIN.left, cover ? PAGE.height * 0.62 + 30 : 190, { width: inner, lineGap: -6, height: 110, ellipsis: true });
  doc.moveDown(0.4).font(FONT.text).fontSize(10.5).fillColor('#d8cfc0').text(clean(heroes.map((h) => h.name).join(', ')) || clean(campaign.theme), { width: inner, height: 40, ellipsis: true });
  const when = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
  const span = [...new Set([events[0]?.createdAt, events.at(-1)?.createdAt].filter((d): d is string => Boolean(d)).map(when))].join(' a ');
  doc.moveDown(0.3).fontSize(9).fillColor('#a79d8c').text(span, { width: inner });

  // O grupo
  doc.addPage();
  if (campaign.publicBriefing) doc.font(FONT.italic).fontSize(11).fillColor(SOFT).text(clean(campaign.publicBriefing), { width: inner, lineGap: 3 });
  if (heroes.length) {
    chapter('Os heróis');
    for (const h of heroes) heroEntry(h);
  }
  function heroEntry(h: Character) {
    const portrait = picture(h.portraitUrl);
    const left = MARGIN.left + (portrait ? 74 : 0);
    const about = clean(h.appearance || h.backstory || '').slice(0, 260);
    const width = inner - (left - MARGIN.left);
    doc.font(FONT.text).fontSize(9.5);
    need(Math.max(portrait ? 74 : 0, 34 + doc.heightOfString(about, { width })) + 10);
    const y = doc.y;
    if (portrait) {
      try {
        doc.save().roundedRect(MARGIN.left, y, 62, 62, 4).clip().image(portrait, MARGIN.left, y, { cover: [62, 62], align: 'center', valign: 'center' });
      } catch {
        // segue sem o retrato
      }
      doc.restore();
    }
    doc.font(FONT.bold).fontSize(11).fillColor(INK).text(clean(h.name), left, y, { width });
    doc.font(FONT.text).fontSize(9.5).fillColor(SOFT).text(`${clean(h.archetype)}, nível ${h.level}`, { width });
    if (about) doc.fillColor(INK).text(about, { width, lineGap: 1.5 });
    doc.x = MARGIN.left;
    doc.y = Math.max(doc.y, portrait ? y + 62 : 0) + 12;
  }

  // A história
  const titles = new Map<string, string>();
  const images = new Map<string, string>();
  for (const m of marks) {
    if (m.title) titles.set(m.eventId, m.title);
    if (m.image) images.set(m.eventId, m.image);
  }
  doc.addPage();
  let next: string | undefined = titles.get('') ?? (titles.size === 0 ? campaign.currentScene : 'O começo');
  let lastPicture: string | undefined;
  for (const e of events) {
    if (e.metadata?.card === 'ending' || e.metadata?.card === 'recap') continue;
    const moment = momentOf(e);
    if (e.type === 'narration' && e.content.trim()) {
      // O epílogo abre página própria, com o destino de cada um.
      if (ending && e.content === ending.text) break;
      if (next) chapter(next);
      next = undefined;
      const url = images.get(e.id);
      const bytes = url !== lastPicture ? picture(url) : undefined;
      if (bytes) {
        drawPicture(bytes, 170);
        lastPicture = url;
      }
      paragraphs(e.content);
    } else if (e.type === 'player_action' && !/passa a vez nesta rodada|passou o turno/.test(e.content)) {
      need(30);
      doc.moveDown(0.2).font(FONT.bold).fontSize(9.5).fillColor(ACCENT).text(`${clean(e.actorName ?? '')}  `, MARGIN.left + 14, doc.y, { width: inner - 14, continued: true });
      doc.font(FONT.italic).fillColor(SOFT).text(clean(e.content) || '...', { lineGap: 2, paragraphGap: 7 });
      doc.x = MARGIN.left;
    } else if (moment) {
      doc.font(FONT.bold).fontSize(9.5);
      const height = doc.heightOfString(moment, { width: inner - 24 }) + 14;
      need(height + 10);
      const y = doc.y + 2;
      doc.rect(MARGIN.left, y, 3, height).fill(ACCENT);
      doc.fillColor(INK).text(moment, MARGIN.left + 14, y + 7, { width: inner - 24 });
      doc.x = MARGIN.left;
      doc.y = y + height + 9;
    }
    next = titles.get(e.id) ?? next;
  }

  if (ending) {
    doc.addPage();
    chapter('Epílogo');
    paragraphs(ending.text);
    if (ending.fates.length) {
      chapter('O destino de cada um');
      for (const f of ending.fates) {
        need(44);
        doc.font(FONT.bold).fontSize(11).fillColor(INK).text(clean(f.name), { width: inner });
        doc.font(FONT.text).fontSize(10.5).text(clean(f.text), { width: inner, lineGap: 2.5, paragraphGap: 9 });
      }
    }
  }

  const { count } = doc.bufferedPageRange();
  for (let i = 1; i < count; i++) {
    doc.switchToPage(i);
    // Escrever abaixo da margem criaria uma página nova a cada número.
    doc.page.margins.bottom = 0;
    doc.font(FONT.text).fontSize(8.5).fillColor(SOFT).text(String(i), 0, PAGE.height - 36, { width: PAGE.width, align: 'center', lineBreak: false });
  }
  doc.end();
  return finished;
}
