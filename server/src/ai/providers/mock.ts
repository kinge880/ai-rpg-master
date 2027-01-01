import crypto from 'node:crypto';
import type { AIGenerateResult, AIMessage, AIProvider, AIToolCall, AIToolDefinition } from '../types.js';

export class MockGMProvider implements AIProvider {
  public name = 'mock';

  async generate(params: {
    model: string;
    messages: AIMessage[];
    tools?: AIToolDefinition[];
  }): Promise<AIGenerateResult> {
    const lastMsg = params.messages[params.messages.length - 1];
    const systemText = params.messages.find((m) => m.role === 'system')?.content ?? '';
    const userText = params.messages
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .join('\n');

    // If this is a tool result follow-up, return final narration
    if (lastMsg?.role === 'tool') {
      return {
        text: 'As sombras se movem ao redor da praça enevoada. O sino da capela antiga badala sozinho uma única vez — e vocês sentem que algo oculto acabou de notar a presença do grupo. O que vocês fazem?',
        toolCalls: [],
        inputTokens: 320,
        outputTokens: 65,
      };
    }

    // Summarizer role
    if (systemText.includes('RESUMIDOR')) {
      return {
        text: 'O grupo explorou a região inicial, interagiu com habitantes locais e descobriu indícios de uma ameaça oculta nas ruínas próximas.',
        toolCalls: [],
        inputTokens: 180,
        outputTokens: 35,
      };
    }

    // Session zero
    if (systemText.includes('FASE: session_zero')) {
      if (userText.toLowerCase().includes('começar') || userText.toLowerCase().includes('pronto')) {
        return {
          text: 'Perfeito! A atmosfera está definida. Preparei o mundo e seus segredos. Vamos agora para a criação dos seus personagens — escolham um arquétipo na aba Ficha!',
          toolCalls: [
            {
              id: crypto.randomUUID(),
              name: 'advance_campaign_phase',
              arguments: { phase: 'char_creation' },
            },
            {
              id: crypto.randomUUID(),
              name: 'update_narrative_plan',
              arguments: {
                worldBible: 'O Vale de Valenmoor guarda um pacto antigo sob a Torre Quebrada.',
                sceneLocation: 'Taverna da Brasa Fria',
                hiddenThreats: ['Sombra Espreitadora observando a estrada norte'],
                npcLies: ['Estalajadeiro Garett esconde que vendeu suprimentos a cultistas'],
                openMysteries: ['Por que as caravanas desaparecem na neblina?'],
              },
            },
          ],
          inputTokens: 400,
          outputTokens: 110,
        };
      }
      return {
        text: 'Bem-vindos à Sessão Zero! Antes de começarmos nossa aventura, me digam: qual clima vocês preferem hoje — **Fantasia Sombria e Mistério**, **Aventura Heroica Clássica** ou **Sobrevivência e Exploração**? E existe algum tema que preferem evitar na mesa?',
        toolCalls: [],
        inputTokens: 280,
        outputTokens: 70,
      };
    }

    // Active game: trigger rich tool calls depending on user text
    // Só o que chegou depois da última narração conta; senão uma palavra antiga pediria o mesmo teste para sempre.
    const lastNarration = params.messages.map((m) => m.role).lastIndexOf('assistant');
    const fresh = params.messages.slice(lastNarration + 1).filter((m) => m.role === 'user');
    const rolled = fresh.some((m) => m.content.includes('[RESULTADO OFICIAL DO SERVIDOR]'));
    const actions = fresh.filter((m) => m.content.startsWith('[PÚBLICO] [') && !m.content.includes('[CONVERSA DO GRUPO'));
    const lower = rolled ? '' : (actions.length > 0 ? actions : fresh).map((m) => m.content).join('\n').toLowerCase();
    const toolCalls: AIToolCall[] = [];

    if (lower.includes('combate') || lower.includes('ataco') || lower.includes('emboscada')) {
      toolCalls.push({
        id: crypto.randomUUID(),
        name: 'start_combat',
        arguments: {
          mapTitle: 'Pátio da Capela Abandonada',
          enemies: [
            { name: 'Batedor das Sombras', hp: 14, defense: 13, attackBonus: 3, damageDice: '1d6+1' },
            { name: 'Cão Espectral', hp: 10, defense: 12, attackBonus: 4, damageDice: '1d6' },
          ],
        },
      });
    } else if (lower.includes('investigo') || lower.includes('procuro') || lower.includes('olho') || lower.includes('teste')) {
      toolCalls.push({
        id: crypto.randomUUID(),
        name: 'request_roll',
        arguments: {
          targetCharacterName:
            params.messages.map((m) => m.content.match(/=== PERSONAGENS DOS JOGADORES ===\s*[-•*\s]*\**([^\n(*:|\[]+)/)?.[1]?.trim()).find(Boolean) ??
            'Aventureiro',
          reason: 'Percepção para notar marcas ocultas no chão',
          attribute: 'SAB',
          skill: 'percepcao',
          dc: 13,
        },
      });
    } else {
      toolCalls.push(
        {
          id: crypto.randomUUID(),
          name: 'update_narrative_plan',
          arguments: {
            sceneLocation: 'Vila de Cinza-Bruma',
            hiddenThreats: ['Criatura escondida no poço central'],
            npcLies: ['Prefeito Aldric diz que os moradores viajaram para a capital'],
            approachingDanger: {
              title: 'O Despertar da Névoa',
              description: 'Ao cair da noite, os sinos chamam as criaturas da floresta.',
              progress: 1,
              maxProgress: 4,
              preventionClues: ['Símbolos de sal quebrados na porta da capela'],
            },
            openMysteries: ['O paradeiro dos 12 moradores desaparecidos'],
          },
        },
        {
          id: crypto.randomUUID(),
          name: 'upsert_npc',
          arguments: {
            name: 'Aldric, o Prefeito',
            role: 'Autoridade Local',
            publicSummary: 'Homem pálido com olheiras profundas que aperta um rosário de prata.',
            knows: ['Os moradores foram levados para as catacumbas sob o poço'],
            wants: ['Que o grupo vá embora antes do anoitecer'],
            hiddenAgenda: 'Fez um acordo para poupar sua própria família.',
            location: 'Praça Central',
          },
        },
        {
          id: crypto.randomUUID(),
          name: 'update_world_map',
          arguments: {
            addOrUpdateNodes: [
              {
                id: 'node-vila',
                name: 'Vila de Cinza-Bruma',
                type: 'village',
                x: 500,
                y: 350,
                discovered: true,
                description: 'Vila silenciosa envolta em neblina espessa.',
              },
              {
                id: 'node-catacumbas',
                name: 'Catacumbas do Poço',
                type: 'dungeon',
                x: 680,
                y: 230,
                discovered: false,
                description: 'Entradas antigas sob a vila.',
              },
            ],
            addRoutes: [{ from: 'node-vila', to: 'node-catacumbas', dangerLevel: 'deadly' }],
            partyNodeId: 'node-vila',
          },
        },
        {
          id: crypto.randomUUID(),
          name: 'log_journal',
          arguments: {
            entry: 'O grupo chegou à Vila de Cinza-Bruma e encontrou o prefeito Aldric nervoso.',
          },
        },
        {
          id: crypto.randomUUID(),
          name: 'update_scene',
          arguments: {
            currentScene: 'Capítulo I · A Vila de Cinza-Bruma',
            atmosphere: 'Neblina densa e silêncio inquietante',
            tensionLevel: 3,
            suggestedActions: [
              'Investigar as marcas de sal nas portas',
              'Interrogar o Prefeito Aldric sobre os moradores',
              'Examinar o poço antigo no centro da praça',
            ],
          },
        }
      );
    }

    return {
      text: '',
      toolCalls,
      inputTokens: 420,
      outputTokens: 140,
    };
  }
}
