import fs from 'node:fs';
import path from 'node:path';
import type { GameDatabase } from '../db/database.js';
import { attitudeFromRelationship } from '../engine/rules.js';

export interface WikiLintIssue {
  severity: 'error' | 'warn';
  code: string;
  message: string;
}

export interface WikiLintReport {
  ok: boolean;
  campaignId: string;
  checkedAt: string;
  issues: WikiLintIssue[];
}

export function slugifyWikiName(name: string): string {
  const clean = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  // O Windows não aceita arquivos chamados CON, AUX e outros nomes antigos.
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(clean)) return `${clean}_`;
  return clean.slice(0, 80) || 'entrada';
}

export class WikiEngine {
  constructor(public readonly baseDir: string) {}

  public getRulesDir(): string {
    return path.join(this.baseDir, 'regras');
  }

  public getCampaignDir(campaignId: string): string {
    return path.join(this.baseDir, 'campanhas', campaignId);
  }

  public removeCampaign(campaignId: string): void {
    fs.rmSync(this.getCampaignDir(campaignId), { recursive: true, force: true });
  }

  public ensureBaseRules(): void {
    const dir = this.getRulesDir();
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(path.join(dir, 'INDEX.md'))) {
      return;
    }

    const rulesFiles: Record<string, string> = {
      'Combate.md': `# Regras de Combate — Crônicas d20 Lite

- **Iniciativa:** \`1d20 + DES\` para cada participante no início do combate.
- **Economia de Turno:** 1 Ação Principal, 1 Ação Bônus e 1 Movimento por turno.
- **Ataque:** \`1d20 + bônus de ataque\` contra a Defesa do alvo (\`10 + DES + Armadura + Postura\`).
- **Crítico:** 20 natural (ou margem da arma) multiplica os dados de dano da arma.
- **Posturas, por uma rodada:** Defensiva (+2 defesa, -4 ataque), Defesa total (+4 defesa, sem atacar), Normal (0).
- **Sem arma equipada:** dano desarmado padrão \`1d4\`.
`,
      'Testes_e_Pericias.md': `# Regras de Testes e Perícias — Crônicas d20 Lite

- **Rolagem:** \`1d20 + modificador do atributo + bônus de proficiência (+2 se treinado)\`.
- **Classes de Dificuldade (CD):** Fácil \`10\`, Normal \`13\`, Difícil \`16\`, Heroica \`19\`.
- **Vantagem / Desvantagem:** Rola 2d20 e usa o maior (Vantagem) ou o menor (Desvantagem).
- **Autoridade:** Toda rolagem é calculada e persistida exclusivamente pelo servidor.
`,
      'Condicoes_e_Morte.md': `# Condições, Ferimentos e Morte — Crônicas d20 Lite

- **Caído:** Desvantagem em ataques corpo a corpo; requer movimento para levantar.
- **Abalado / Amedrontado:** Penalidade em testes sob pressão.
- **Sangrando:** Aplica \`-1 PV\` automático por rodada até estabilizar.
- **Primeiros Socorros:** Teste de Medicina/Sabedoria \`CD 15\` estanca Sangramento e recupera PV.
- **Inconsciente / Morto:** Ao atingir \`0 PV\` o personagem cai Inconsciente; ao atingir o limiar negativo (\`-floor(CON/2)\`), morre.
`,
    };

    for (const [filename, content] of Object.entries(rulesFiles)) {
      fs.writeFileSync(path.join(dir, filename), content, 'utf8');
    }
  }

  /**
   * Operação INGEST: compila o estado oficial do SQLite em páginas Markdown interligadas.
   */
  public syncCampaign(db: GameDatabase, campaignId: string): {
    campaignId: string;
    filesWritten: number;
    syncedAt: string;
    dir: string;
  } {
    const campaign = db.getCampaignById(campaignId);
    if (!campaign) {
      throw new Error(`Campanha "${campaignId}" não encontrada para sincronizar wiki.`);
    }

    this.ensureBaseRules();
    const root = this.getCampaignDir(campaignId);
    const dirs = ['Personagens', 'NPCs', 'Locais', 'Sessoes', 'Segredos'];
    for (const sub of dirs) {
      fs.mkdirSync(path.join(root, sub), { recursive: true });
    }

    let filesWritten = 0;
    const current = new Set<string>();
    const writeMd = (relPath: string, content: string) => {
      current.add(path.join(root, relPath));
      fs.writeFileSync(path.join(root, relPath), content, 'utf8');
      filesWritten += 1;
    };

    const chars = db.listCharacters(campaignId);
    const npcs = db.listNPCs(campaignId);
    const worldMap = db.getWorldMap(campaignId);
    const secrets = db.getCampaignSecrets(campaignId);
    const summaries = db.listMemorySummaries(campaignId, 5);
    const recentEvents = db.listStoryEvents(campaignId, 12);

    const nodeSlugByName = new Map<string, string>();
    const nodeSlugById = new Map<string, string>();
    for (const node of worldMap.nodes) {
      const slug = slugifyWikiName(node.name);
      nodeSlugByName.set(node.name.toLowerCase(), slug);
      nodeSlugById.set(node.id, slug);
    }

    const npcSlugByName = new Map<string, string>();
    for (const npc of npcs) {
      npcSlugByName.set(npc.name.toLowerCase(), slugifyWikiName(npc.name));
    }

    // 1. Personagens
    const charLinks: string[] = [];
    for (const c of chars) {
      const slug = slugifyWikiName(c.name);
      charLinks.push(
        `- [[Personagens/${slug}]] — ${c.archetype} Nv.${c.level} (${c.hpCurrent}/${c.hpMax} PV, ${c.peCurrent}/${c.peMax} PE, ${c.gold} PO)`
      );
      const md = `# ${c.name}

- **Arquétipo / Raça:** ${c.archetype} · ${c.race} (Nível ${c.level})
- **PV:** ${c.hpCurrent}/${c.hpMax} | **PE:** ${c.peCurrent}/${c.peMax} | **Defesa:** ${c.defense} | **Ouro:** ${c.gold} PO
- **Condições:** ${c.conditions.length ? c.conditions.join(', ') : 'Nenhuma'}
- **Habilidades:** ${c.abilities.map((a) => `${a.name} (${a.costPE} PE)`).join(', ') || 'Nenhuma'}
- **Inventário:** ${c.inventory.map((i) => `${i.name} (${i.quantity}x)`).join(', ') || 'Vazio'}

## História e Personalidade
- **Aparência:** ${c.appearance}
- **Personalidade:** ${c.personality}
- **Origem:** ${c.backstory}
`;
      writeMd(`Personagens/${slug}.md`, md);
    }

    // 2. NPCs
    const npcLinks: string[] = [];
    for (const n of npcs) {
      const slug = npcSlugByName.get(n.name.toLowerCase())!;
      const locSlug = n.location ? nodeSlugByName.get(n.location.toLowerCase()) : undefined;
      const locRef = locSlug ? `[[Locais/${locSlug}]]` : n.location || 'Desconhecido';
      const att = n.attitude ?? attitudeFromRelationship(n.relationship);
      npcLinks.push(`- [[NPCs/${slug}]] — ${n.role} (${n.status}, atitude: ${att})`);
      const md = `# ${n.name}

- **Papel:** ${n.role}
- **Status:** ${n.status} | **Atitude:** ${att} (${n.relationship})
- **Localização:** ${locRef}
- **Resumo Público:** ${n.publicSummary || 'Sem descrição'}

## Memória do NPC
- **Sabe:** ${n.knows.join('; ') || 'Nada registrado'}
- **Deseja:** ${n.wants.join('; ') || 'Nada registrado'}
- **[SECRETO] Agenda Oculta:** ${n.hiddenAgenda || 'Nenhuma'}
`;
      writeMd(`NPCs/${slug}.md`, md);
    }

    // 3. Locais
    const locLinks: string[] = [];
    for (const node of worldMap.nodes) {
      const slug = nodeSlugById.get(node.id)!;
      const connectedRoutes = worldMap.routes
        .filter((r) => r.from === node.id || r.to === node.id)
        .map((r) => {
          const otherId = r.from === node.id ? r.to : r.from;
          const otherSlug = nodeSlugById.get(otherId);
          return otherSlug ? `[[Locais/${otherSlug}]]` : null;
        })
        .filter(Boolean);

      const npcsHere = npcs
        .filter((n) => n.location && n.location.toLowerCase() === node.name.toLowerCase())
        .map((n) => `[[NPCs/${npcSlugByName.get(n.name.toLowerCase())}]]`);

      locLinks.push(
        `- [[Locais/${slug}]] — ${node.type} (${node.discovered ? 'descoberto' : 'oculto'})`
      );

      const md = `# ${node.name}

- **Tipo:** ${node.type} | **Descoberto:** ${node.discovered ? 'Sim' : 'Não'}
- **Descrição:** ${node.description}
- **Rotas:** ${connectedRoutes.join(', ') || 'Nenhuma'}
- **NPCs Presentes:** ${npcsHere.join(', ') || 'Nenhum'}
`;
      writeMd(`Locais/${slug}.md`, md);
    }

    // Quem saiu da história também sai da pasta.
    for (const sub of ['Personagens', 'NPCs', 'Locais']) {
      for (const file of fs.readdirSync(path.join(root, sub))) {
        const full = path.join(root, sub, file);
        if (file.endsWith('.md') && !current.has(full)) fs.rmSync(full, { force: true });
      }
    }

    // 4. Sessoes/Resumo_Atual.md
    const partyNodeSlug = worldMap.partyNodeId ? nodeSlugById.get(worldMap.partyNodeId) : undefined;
    const resumoMd = `# Resumo Atual — ${campaign.title}

- **Fase:** ${campaign.phase} | **Tensão:** ${campaign.tensionLevel}/5
- **Cena Atual:** ${campaign.currentScene}
- **Local do Grupo:** ${partyNodeSlug ? `[[Locais/${partyNodeSlug}]]` : 'Não definido'}
- **Objetivos:** ${campaign.objectives.join(' | ') || 'Nenhum'}

## Resumos Anteriores
${summaries.length ? summaries.map((s) => `- ${s.summary}`).join('\n') : '- (Sem resumos compactados ainda)'}

## Eventos Recentes
${recentEvents.map((e) => `- [${e.type}] **${e.actorName || 'Sistema'}:** ${e.content}`).join('\n') || '- (Nenhum evento)'}
`;
    writeMd('Sessoes/Resumo_Atual.md', resumoMd);

    // 5. Segredos/Plano_do_Mestre.md
    const plan = secrets.narrativePlan;
    const segredosMd = `# Plano Secreto do Mestre (Invisível aos Jogadores)

- **Bíblia do Mundo:** ${secrets.worldBible || '(ainda não definida)'}
- **Local do Plano:** ${plan.sceneLocation}
- **Ameaças Ocultas:** ${plan.hiddenThreats.join(' | ') || 'Nenhuma'}
- **Mentiras de NPCs:** ${plan.npcLies.join(' | ') || 'Nenhuma'}
- **Mistérios Abertos:** ${plan.openMysteries.join(' | ') || 'Nenhum'}
- **Pistas Descobertas:** ${plan.discoveredClues.join(' | ') || 'Nenhuma'}
- **Consequências Pendentes:** ${plan.pendingConsequences.join(' | ') || 'Nenhuma'}
`;
    writeMd('Segredos/Plano_do_Mestre.md', segredosMd);

    const hasFullCompendium = fs.existsSync(path.join(this.getRulesDir(), 'INDEX.md'));
    const rulesLinksLine = hasFullCompendium
      ? '[[INDEX]] · [[08_Combate_e_Acoes]] · [[03_Pericias_e_Testes]] · [[09_Vida_Condicoes_Perigos_e_Morte]]'
      : '[[Combate]] · [[Testes_e_Pericias]] · [[Condicoes_e_Morte]]';

    // 6. index.md
    const indexMd = `# Índice da Wiki — ${campaign.title}

- **Resumo:** [[Sessoes/Resumo_Atual]]
- **Segredos:** [[Segredos/Plano_do_Mestre]]
- **Regras:** ${rulesLinksLine}

## Personagens (${chars.length})
${charLinks.join('\n') || '- Nenhum personagem'}

## NPCs (${npcs.length})
${npcLinks.join('\n') || '- Nenhum NPC'}

## Locais (${worldMap.nodes.length})
${locLinks.join('\n') || '- Nenhum local'}
`;
    writeMd('index.md', indexMd);

    // 7. log.md (append-only)
    const syncedAt = new Date().toISOString();
    const logLine = `## [${syncedAt}] ingest | Cena: ${campaign.currentScene} | PCs: ${chars.length}, NPCs: ${npcs.length}, Locais: ${worldMap.nodes.length}\n`;
    fs.appendFileSync(path.join(root, 'log.md'), logLine, 'utf8');
    filesWritten += 1;

    return { campaignId, filesWritten, syncedAt, dir: root };
  }

  /**
   * Operação QUERY CIRÚRGICA: injeta apenas as páginas relevantes à cena/ações atuais.
   */
  public buildSurgicalContext(db: GameDatabase, campaignId: string): string {
    const root = this.getCampaignDir(campaignId);
    const indexPath = path.join(root, 'index.md');
    if (!fs.existsSync(indexPath)) {
      this.syncCampaign(db, campaignId);
    }

    const campaign = db.getCampaignById(campaignId);
    if (!campaign) return '';

    const npcs = db.listNPCs(campaignId);
    const chars = db.listCharacters(campaignId);
    const worldMap = db.getWorldMap(campaignId);
    const combat = db.getCombat(campaignId);
    const recentEvents = db.listStoryEvents(campaignId, 6);

    const searchHaystack = [
      campaign.currentScene,
      ...recentEvents.map((e) => e.content),
    ]
      .join(' ')
      .toLowerCase();

    const sections: string[] = [];
    const indexContent = fs.readFileSync(indexPath, 'utf8').trim();
    sections.push(`--- WIKI INDEX ---\n${indexContent}`);

    // Locais relevantes (local atual do grupo ou citados na cena/ações recentes)
    for (const node of worldMap.nodes) {
      const isPartyHere = worldMap.partyNodeId === node.id;
      const isMentioned = searchHaystack.includes(node.name.toLowerCase());
      if (isPartyHere || isMentioned) {
        const p = path.join(root, 'Locais', `${slugifyWikiName(node.name)}.md`);
        if (fs.existsSync(p)) {
          sections.push(`--- LOCAL ATIVO: ${node.name} ---\n${fs.readFileSync(p, 'utf8').trim()}`);
        }
      }
    }

    // NPCs relevantes (citados na cena/ações ou no local do grupo)
    const partyNodeName = worldMap.nodes.find((n) => n.id === worldMap.partyNodeId)?.name.toLowerCase();
    for (const npc of npcs) {
      const mentioned = searchHaystack.includes(npc.name.toLowerCase());
      const atPartyNode = Boolean(partyNodeName && npc.location?.toLowerCase() === partyNodeName);
      if (mentioned || atPartyNode) {
        const p = path.join(root, 'NPCs', `${slugifyWikiName(npc.name)}.md`);
        if (fs.existsSync(p)) {
          sections.push(`--- NPC RELEVANTE: ${npc.name} ---\n${fs.readFileSync(p, 'utf8').trim()}`);
        }
      }
    }

    // Regras cirúrgicas conforme estado atual (prefere compêndio completo; fallback p/ diretório isolado)
    const readRuleSnippet = (preferred: string, fallback?: string): string | null => {
      const p1 = path.join(this.getRulesDir(), preferred);
      const target = fs.existsSync(p1)
        ? p1
        : fallback
        ? path.join(this.getRulesDir(), fallback)
        : '';
      if (!target || !fs.existsSync(target)) return null;
      return fs.readFileSync(target, 'utf8').trim().slice(0, 3800);
    };

    if (combat?.active || /\batac|golpe|combate|espada|inimig|iniciativa|oportunidade/i.test(searchHaystack)) {
      const snippet = readRuleSnippet('08_Combate_e_Acoes.md', 'Combate.md');
      if (snippet) sections.push(snippet);
    }

    const needsConditionRules = chars.some(
      (c) => c.conditions.length > 0 || c.hpCurrent <= Math.ceil(c.hpMax / 2)
    );
    if (needsConditionRules || /\b(?:queda|cair|sangr|inconsciente|morte|veneno|fome|sede)\b/i.test(searchHaystack)) {
      const snippet = readRuleSnippet('09_Vida_Condicoes_Perigos_e_Morte.md', 'Condicoes_e_Morte.md');
      if (snippet) sections.push(snippet);
    }

    if (/\b(?:magia|feiti[çc]|conjur|arcano|ocult|telepatia|cura)\b/i.test(searchHaystack)) {
      const snippet = readRuleSnippet('06_Magias_e_Talentos_Magicos.md');
      if (snippet) sections.push(snippet);
    }

    if (/\b(?:compra|vend|pre[çc]o|mercado|armadura|escudo|arma|servi[çc]o|hospedagem)\b/i.test(searchHaystack)) {
      const snippet = readRuleSnippet('07_Equipamentos_Armas_Armaduras_Servicos.md');
      if (snippet) sections.push(snippet);
    }

    return sections.join('\n\n');
  }

  /**
   * Operação LINT: detecta contradições de estado (NPC morto em ameaça ativa),
   * links quebrados [[WikiLinks]] e dessincronização entre SQLite e Markdown.
   */
  public lintCampaign(db: GameDatabase, campaignId: string): WikiLintReport {
    const issues: WikiLintIssue[] = [];
    const root = this.getCampaignDir(campaignId);
    const indexPath = path.join(root, 'index.md');

    if (!fs.existsSync(indexPath)) {
      issues.push({
        severity: 'error',
        code: 'WIKI_NOT_SYNCED',
        message: 'index.md ausente para esta campanha. Execute syncCampaign.',
      });
      return { ok: false, campaignId, checkedAt: new Date().toISOString(), issues };
    }

    const chars = db.listCharacters(campaignId);
    const npcs = db.listNPCs(campaignId);
    const secrets = db.getCampaignSecrets(campaignId);

    const charDir = path.join(root, 'Personagens');
    const charFiles = fs.existsSync(charDir)
      ? fs.readdirSync(charDir).filter((f) => f.endsWith('.md'))
      : [];
    if (charFiles.length !== chars.length) {
      issues.push({
        severity: 'warn',
        code: 'CHARACTER_COUNT_MISMATCH',
        message: `SQLite tem ${chars.length} personagem(ns), mas a Wiki tem ${charFiles.length} arquivo(s).`,
      });
    }

    // NPC morto citado em ameaças ativas
    const threatsText = [
      ...(secrets.narrativePlan?.hiddenThreats ?? []),
      secrets.narrativePlan?.approachingDanger?.title ?? '',
      secrets.narrativePlan?.approachingDanger?.description ?? '',
    ]
      .join(' ')
      .toLowerCase();

    for (const npc of npcs) {
      if (npc.status === 'dead' && threatsText.includes(npc.name.toLowerCase())) {
        issues.push({
          severity: 'error',
          code: 'DEAD_NPC_IN_ACTIVE_THREAT',
          message: `Contradição: NPC "${npc.name}" está marcado como morto (dead), mas ainda consta em ameaças ativas.`,
        });
      }
    }

    // Verifica links [[Pasta/Arquivo]] quebrados nos .md da campanha
    const rulesIgnore = new Set([
      'INDEX',
      '01_Criacao_de_Ficha_e_Evolucao',
      '02_Racas',
      '03_Pericias_e_Testes',
      '04_Aptidoes',
      '05_Talentos_Combate_Especialista_Pilotagem_Ocultismo',
      '06_Magias_e_Talentos_Magicos',
      '07_Equipamentos_Armas_Armaduras_Servicos',
      '08_Combate_e_Acoes',
      '09_Vida_Condicoes_Perigos_e_Morte',
      'Combate',
      'Testes_e_Pericias',
      'Condicoes_e_Morte',
    ]);
    const scanFiles = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanFiles(full);
        } else if (entry.name.endsWith('.md') && entry.name !== 'log.md') {
          const text = fs.readFileSync(full, 'utf8');
          for (const match of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
            const target = match[1].trim();
            if (rulesIgnore.has(target)) continue;
            const targetPath = path.join(root, `${target}.md`);
            if (!fs.existsSync(targetPath)) {
              issues.push({
                severity: 'error',
                code: 'BROKEN_WIKILINK',
                message: `Link quebrado [[${target}]] em ${path.relative(root, full)}.`,
              });
            }
          }
        }
      }
    };
    scanFiles(root);

    return {
      ok: issues.length === 0,
      campaignId,
      checkedAt: new Date().toISOString(),
      issues,
    };
  }
}
