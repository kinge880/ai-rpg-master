import type { Character } from '@rpg/shared';
import type { AIProvider } from '../ai/types.js';
import type { GameDatabase, VisualCanon } from '../db/database.js';
import { normalizeText } from '../engine/transactions.js';
import type { ImageGenerator } from './imageGenerator.js';
import { fallbackTranslatePortraitPrompt } from './portraitPrompt.js';
import { resolveVisualStyle } from './visualStyle.js';

const MAX_CHARACTERS = 4;
const MAX_CANON = 30;

interface SceneReading {
  scene: string;
  characters: string[];
  characterLooks: Record<string, string>;
  place: string;
  placeLook: string;
  others: Record<string, string>;
}

/** O que define a aparência. Se mudar na ficha, a descrição guardada é refeita. */
function lookSource(c: Character): string {
  return [c.race, c.archetype, c.appearance].join('|');
}

export function visibleCondition(c: Character): string {
  if (c.conditions.some((x) => normalizeText(x).startsWith('mort'))) return 'dead, lying on the ground';
  if (c.hpCurrent <= 0) return 'unconscious, lying on the ground';
  return c.hpCurrent <= c.hpMax / 3 ? 'badly wounded' : '';
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function textMap(value: unknown, max: number): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([k, v]) => [k.trim(), text(v, max)])
      .filter(([k, v]) => k && v)
  );
}

function parseReading(raw: string): SceneReading | undefined {
  try {
    const data = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? '') as Record<string, unknown>;
    const scene = text(data.scene, 450);
    if (scene.length < 15) return undefined;
    return {
      scene,
      characters: Array.isArray(data.characters) ? data.characters.map(String) : [],
      characterLooks: textMap(data.characterLooks, 220),
      place: text(data.place, 80),
      placeLook: text(data.placeLook, 220),
      others: textMap(data.others, 180),
    };
  } catch {
    return undefined;
  }
}

/** Mantém a primeira descrição de cada nome, para a mesma pessoa ou lugar não mudar de cara. */
function remember(known: Record<string, string>, fresh: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries({ ...fresh, ...known }).slice(-MAX_CANON));
}

const SYSTEM = `You are the art director of an RPG. Read the final narration and describe ONE single moment to illustrate: the last important visible moment.
Return ONLY JSON:
{"scene":"20-35 English words: who does what, where, key objects, creatures, light, camera framing","characters":["exact names of player characters visible in that moment"],"characterLooks":{"Name":"English look, max 25 words"},"place":"place name","placeLook":"English look of the place, max 12 words","others":{"NPC or creature name":"English look, max 12 words"}}
Players wait for this answer: compact JSON, no extra text, and leave out every field that would be empty.
RULES:
- Draw only what the narration says. Never add people, creatures or buildings that are not there.
- "characters": only player characters who are really in the moment. If the narration addresses the whole group, list all of them. If none appears, use [].
- "characterLooks": only for player characters marked NEEDS LOOK. Translate the given traits faithfully (gender, age, height, build, hair, skin, race) and add nothing that contradicts them.
- Known places and people keep the same name and look. Do not describe them again in "placeLook" or "others".
- A dead, unconscious or wounded character must be shown that way.
- No text, letters or interface in the image.`;

/** Lê a narração final e monta o prompt com o momento, os personagens presentes, o lugar e o estilo. */
export async function buildScenePrompt(
  db: GameDatabase,
  campaignId: string,
  narration: string,
  llm?: { provider: AIProvider; model: string }
): Promise<{ prompt: string; seedKey: string }> {
  const camp = db.getCampaignById(campaignId);
  const party = db.listCharacters(campaignId);
  const canon = db.getVisualCanon(campaignId);
  const knownLook = (c: Character) =>
    canon.characters[c.id]?.source === lookSource(c) ? canon.characters[c.id].look : undefined;

  let reading: SceneReading | undefined;
  if (llm) {
    const roster = party.map((c) => {
      const gear = c.inventory.filter((i) => i.equipped).map((i) => i.name).join(', ');
      return [
        `- ${c.name}: ${knownLook(c) ?? `NEEDS LOOK (${c.race}, ${c.archetype}. ${text(c.appearance, 300)})`}`,
        gear && `equipped: ${gear}`,
        visibleCondition(c),
      ]
        .filter(Boolean)
        .join('; ');
    });
    try {
      const res = await llm.provider.generate({
        model: llm.model,
        temperature: 0.2,
        signal: AbortSignal.timeout(20_000),
        messages: [
          { role: 'system', content: SYSTEM },
          {
            role: 'user',
            content: [
              `Theme: ${camp?.theme ?? ''}`,
              `Current place: ${camp?.currentScene ?? ''}`,
              `Atmosphere: ${camp?.atmosphere ?? ''}`,
              ...(camp?.contentLimits ? [`NEVER depict: ${camp.contentLimits}`] : []),
              `Player characters:\n${roster.join('\n') || '(none)'}`,
              `Known places: ${JSON.stringify(canon.places)}`,
              `Known people and creatures: ${JSON.stringify(canon.others)}`,
              `Narration:\n${narration.slice(-2500)}`,
              'Answer with the JSON only. The narration is in Portuguese, but the image model reads only ENGLISH: translate every value of scene, characterLooks, placeLook and others to English. Keep only the names as they are.',
            ].join('\n'),
          },
        ],
      });
      reading = parseReading(res.text || '');
    } catch {
      // Sem a leitura da IA, a própria narração descreve a cena.
    }
  }

  const same = (a: string, b: string) => normalizeText(a) === normalizeText(b);
  const mentioned = ` ${normalizeText(narration)} `;
  const visible = party
    .filter((c) =>
      reading ? reading.characters.some((n) => same(n, c.name)) : mentioned.includes(` ${normalizeText(c.name)} `)
    )
    .slice(0, MAX_CHARACTERS);

  const next: VisualCanon = { characters: { ...canon.characters }, places: canon.places, others: canon.others };
  const looks = visible.map((c) => {
    const fresh = Object.entries(reading?.characterLooks ?? {}).find(([n]) => same(n, c.name))?.[1];
    const look = knownLook(c) ?? fresh;
    if (look) next.characters[c.id] = { source: lookSource(c), look };
    return [look ?? fallbackTranslatePortraitPrompt(c, false), visibleCondition(c)].filter(Boolean).join(', ');
  });

  const findKnown = (known: Record<string, string>, name: string) =>
    Object.entries(known).find(([n]) => same(n, name))?.[1];
  const place = reading?.place || camp?.currentScene || '';
  const placeLook = findKnown(canon.places, place) ?? reading?.placeLook ?? '';
  const sceneText = reading?.scene ?? text(narration.slice(-350), 350);
  const inScene = ` ${normalizeText(`${narration} ${sceneText}`)} `;
  const others = Object.entries({ ...(reading?.others ?? {}), ...canon.others })
    .filter(([n]) => inScene.includes(` ${normalizeText(n)} `))
    .filter(([n]) => !party.some((c) => same(c.name, n)))
    .slice(0, 3);

  if (reading) {
    if (place && placeLook && !findKnown(canon.places, place)) {
      next.places = remember(canon.places, { [place]: placeLook });
    }
    const unknown = Object.entries(reading.others).filter(
      ([n]) => !findKnown(canon.others, n) && !party.some((c) => same(c.name, n))
    );
    next.others = remember(canon.others, Object.fromEntries(unknown));
    // Relido agora: outra cena pode ter registrado algo enquanto a IA respondia.
    const latest = db.getVisualCanon(campaignId);
    db.saveVisualCanon(campaignId, {
      characters: { ...latest.characters, ...next.characters },
      places: remember(latest.places, next.places),
      others: remember(latest.others, next.others),
    });
  }

  const prompt = [
    sceneText,
    placeLook ? `Setting: ${placeLook}` : '',
    looks.length > 0 ? `Characters, fully clothed in practical adventuring clothes: ${looks.map((l, i) => `${visible[i].name} (${l})`).join('; ')}` : '',
    others.length > 0 ? `Also present: ${others.map(([n, l]) => `${n} (${l})`).join('; ')}` : '',
  ]
    .filter(Boolean)
    .join('. ');
  return { prompt: prompt.slice(0, 1400), seedKey: `${campaignId}:${normalizeText(place)}` };
}

/** Gera a ilustração sem publicar. `isCurrent` evita gastar geração com uma cena que já passou. */
export async function renderScene(
  db: GameDatabase,
  imageGen: ImageGenerator,
  campaignId: string,
  build: () => Promise<{ prompt: string; seedKey: string }>,
  isCurrent: () => boolean
): Promise<{ url: string; prompt: string } | undefined> {
  const cfg = db.getInternalAIConfig();
  if (cfg.imageProvider === 'off') return undefined;
  const { prompt, seedKey } = await build();
  const camp = db.getCampaignById(campaignId);
  const url = await imageGen.generateSceneImage(prompt, cfg, {
    style: resolveVisualStyle(camp?.visualStyle, camp?.theme),
    seedKey,
    isCurrent,
  });
  return url && isCurrent() ? { url, prompt } : undefined;
}

/**
 * Gera e publica a ilustração. Se outra narração pública chegar antes de a
 * imagem ficar pronta, o resultado é descartado para não ilustrar uma cena antiga.
 */
export async function illustrateScene(
  db: GameDatabase,
  imageGen: ImageGenerator,
  campaignId: string,
  build: () => Promise<{ prompt: string; seedKey: string }>,
  onReady?: () => void
): Promise<void> {
  const narrationId = db.getLatestPublicNarrationId(campaignId);
  const image = await renderScene(
    db,
    imageGen,
    campaignId,
    build,
    () => db.getLatestPublicNarrationId(campaignId) === narrationId
  );
  if (!image) return;
  db.updateCampaignMeta(campaignId, { sceneImageUrl: image.url, sceneImagePrompt: image.prompt });
  onReady?.();
}
