import { describe, expect, it } from 'vitest';
import { fallbackTranslatePortraitPrompt } from '../server/src/media/portraitPrompt.js';
import { ImageGenerator } from '../server/src/media/imageGenerator.js';

describe('Geração Fiel de Aparência / Retrato', () => {
  it('traduz corretamente descrição em português com typo ("homem baixo, magro de cabelos evrmelhos") para inglês antes da classe', () => {
    const prompt = fallbackTranslatePortraitPrompt({
      race: 'Humano',
      archetype: 'Guerreiro',
      appearance: 'homem baixo, magro de cabelos evrmelhos',
    });

    const lower = prompt.toLowerCase();
    expect(lower).toContain('three-quarter body');
    expect(lower).toContain('man');
    expect(lower).toContain('short stature');
    expect(lower).toContain('skinny');
    expect(lower).toContain('red ginger hair');
    expect(lower).not.toContain('muscular');
    expect(lower).not.toContain('tall');
    expect(lower.indexOf('red ginger hair')).toBeLessThan(lower.indexOf('fighter'));
  });

  it('gera URL do Pollinations para retrato usando model=flux e enhance=false', () => {
    const imgGen = new ImageGenerator();
    const url = imgGen.buildPollinationsUrl('short skinny man with bright red hair', 512, 640, 'portrait');
    expect(url).toContain('model=flux');
    expect(url).toContain('enhance=false');
    expect(url).toContain('width=512&height=640');
    expect(url).not.toContain('dark%20fantasy');
  });
});
