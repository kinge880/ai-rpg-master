import React, { useId } from 'react';
import type { CoverScene } from '@rpg/shared';

/**
 * Capas próprias, desenhadas em camadas de silhueta. Não dependem de internet nem de IA.
 * O assunto fica entre x=280 e x=520 para funcionar cortado em pé (cartão) e deitado (destaque).
 */
const PALETTE: Record<CoverScene, [sky: string, glow: string, far: string, mid: string, near: string, light: string]> = {
  farol: ['#0d3b4a', '#4f9c9a', '#1b5560', '#0c3540', '#061d25', '#ffe3a1'],
  castelo: ['#47203a', '#e2683f', '#7c3340', '#431c30', '#1d0d1c', '#ffc46b'],
  estacao: ['#151238', '#e8743b', '#3a2a63', '#221a47', '#0d0a24', '#ffd08a'],
  sertao: ['#c4492c', '#ffc24f', '#b23e2b', '#7a2525', '#3a1219', '#fff0c2'],
  cidade: ['#21334a', '#6d8aa0', '#2f4a63', '#1b2e43', '#0b1624', '#ffcf6e'],
  baile: ['#3b1a45', '#c77aa0', '#5e2b5d', '#3a1a42', '#190a20', '#ffd9a0'],
  mata: ['#10442f', '#a8c95a', '#1f6141', '#0f3f2c', '#051d16', '#ff8a3d'],
  trem: ['#1d2b5c', '#f09a5b', '#3b4480', '#242c5e', '#0e1231', '#ffe0a0'],
};

const STARS = Array.from({ length: 46 }, (_, i) => ({
  x: (i * 173 + 31) % 800,
  y: (i * 97 + 17) % 250,
  r: 0.7 + ((i * 7) % 5) * 0.3,
}));

const ridge = (points: string) => `M0 520 L${points} L800 520 Z`;

function Scene({ scene }: { scene: CoverScene }) {
  const [, , far, mid, near, light] = PALETTE[scene];
  switch (scene) {
    case 'farol':
      return (
        <>
          <path d="M412 168 L800 70 L800 236 Z M388 168 L0 96 L0 214 Z" fill={light} opacity=".26" />
          <path d="M0 348 Q100 334 200 348 T400 348 T600 348 T800 348 V520 H0 Z" fill={far} />
          <path d="M190 400 L262 352 L318 346 L352 322 L452 322 L494 350 L560 366 L624 408 Z" fill={mid} />
          <path d="M374 322 L384 190 H416 L426 322 Z" fill={near} />
          <path d="M378 268 H422 L420 244 H380 Z" fill={far} />
          <path d="M374 190 H426 V182 H374 Z M384 182 V154 H416 V182 Z M378 154 L400 134 L422 154 Z" fill={near} />
          <rect x="389" y="158" width="22" height="22" fill={light} />
          <circle cx="400" cy="169" r="34" fill={light} opacity=".35" />
          <path d="M452 322 V296 L472 280 L492 296 V350 Z" fill={near} />
          <rect x="467" y="302" width="9" height="12" fill={light} />
          <path d="M0 408 Q80 392 160 408 T320 408 T480 408 T640 408 T800 408 V520 H0 Z" fill={near} />
          <path d="M372 424 H428 M360 442 H440 M378 460 H424 M352 480 H446" stroke={light} strokeWidth="3" opacity=".45" strokeLinecap="round" />
        </>
      );
    case 'castelo':
      return (
        <>
          <path d={ridge('0 320 110 230 190 300 300 190 400 280 520 170 640 290 720 220 800 300')} fill={far} />
          <path d="M478 96 C500 74 530 80 548 62 C546 86 566 92 590 84 C572 106 548 112 530 106 C520 122 500 124 486 138 C488 122 476 118 462 122 C470 112 462 104 478 96 Z" fill={near} />
          <path d={ridge('0 420 160 380 280 372 330 330 480 330 540 380 660 372 800 420')} fill={mid} />
          <path d="M318 400 V262 H328 V252 H338 V262 H348 V252 H358 V262 H366 V210 H372 V198 H382 V210 H390 V176 L404 136 L418 176 V210 H426 V198 H436 V210 H442 V262 H450 V252 H460 V262 H470 V252 H480 V262 H490 V400 Z" fill={near} />
          <path d="M404 136 V108 L432 117 L404 126 Z" fill={light} />
          <path d="M388 400 V356 A16 16 0 0 1 420 356 V400 Z M398 232 h12 v22 h-12 Z M336 292 h8 v16 h-8 Z M464 292 h8 v16 h-8 Z" fill={light} />
          <path d={ridge('0 450 200 420 372 400 436 400 620 428 800 446')} fill={near} />
          <path d="M392 400 H416 L450 520 H352 Z" fill={light} opacity=".28" />
        </>
      );
    case 'estacao':
      return (
        <>
          <circle cx="400" cy="560" r="250" fill={light} opacity=".9" />
          <circle cx="400" cy="560" r="290" fill="#e8743b" opacity=".35" />
          <ellipse cx="400" cy="226" rx="170" ry="44" fill="none" stroke={near} strokeWidth="22" />
          <ellipse cx="400" cy="222" rx="170" ry="44" fill="none" stroke={far} strokeWidth="5" />
          <path d="M386 110 H414 V340 H386 Z" fill={near} />
          <path d="M366 196 H434 L446 226 L434 258 H366 L354 226 Z" fill={mid} />
          <path d="M374 214 h12 v12 h-12 Z M394 214 h12 v12 h-12 Z M414 214 h12 v12 h-12 Z" fill={light} />
          <path d="M396 64 H404 V112 H396 Z" fill={near} />
          <circle cx="400" cy="62" r="6" fill="#ff7a5c" />
          <path d="M300 118 H376 V150 H300 Z M424 118 H500 V150 H424 Z M300 300 H376 V332 H300 Z M424 300 H500 V332 H424 Z" fill={mid} stroke={far} strokeWidth="3" />
          <path d="M325 118 V150 M350 118 V150 M450 118 V150 M475 118 V150 M325 300 V332 M350 300 V332 M450 300 V332 M475 300 V332" stroke={far} strokeWidth="3" />
        </>
      );
    case 'sertao':
      return (
        <>
          <circle cx="400" cy="196" r="92" fill={light} />
          <path d={ridge('0 300 120 286 180 250 290 250 330 292 480 300 560 270 660 268 720 300 800 296')} fill={far} />
          <path d="M0 318 H800 V520 H0 Z" fill={mid} />
          <ellipse cx="400" cy="384" rx="92" ry="36" fill={light} opacity=".55" />
          <path d="M60 352 H250 M520 346 H760 M110 420 H300 M500 430 H700 M320 466 H470" stroke={light} strokeWidth="3" opacity=".4" strokeLinecap="round" />
          <path d="M296 440 V250 a11 11 0 0 1 22 0 V330 H336 V292 a9 9 0 0 1 18 0 V350 H318 V440 Z M296 372 H272 V318 a8 8 0 0 0 -16 0 V388 H296 Z" fill={near} />
          <path d="M440 318 C440 300 446 290 458 288 L452 280 H446 C446 276 452 272 458 271 C460 260 476 260 478 271 C484 272 490 276 490 280 H484 L478 288 C492 292 496 302 496 318 L504 400 H488 L482 348 H454 L448 400 H432 Z" fill={near} />
          <path d="M448 404 L454 452 H482 L488 404 Z" fill={near} opacity=".4" />
          <path d={ridge('0 470 180 452 330 440 520 458 800 446')} fill={near} />
        </>
      );
    case 'cidade':
      return (
        <>
          <path d="M0 520 V230 H70 V180 H140 V250 H200 V150 H270 V210 H330 V120 H372 V92 H430 V120 H470 V230 H540 V170 H610 V240 H680 V140 H740 V220 H800 V520 Z" fill={far} />
          <path d="M0 520 V330 H90 V270 H170 V350 H240 V240 H312 V520 Z M488 520 V250 H560 V330 H630 V280 H710 V350 H800 V520 Z" fill={mid} />
          {[252, 270, 288].flatMap((x) => [262, 292, 322, 352].map((y) => <rect key={`${x}${y}`} x={x} y={y} width="9" height="14" fill={light} opacity={(x + y) % 4 ? 0.85 : 0.2} />))}
          {[502, 520, 538].flatMap((x) => [272, 302, 332, 362].map((y) => <rect key={`${x}${y}`} x={x} y={y} width="9" height="14" fill={light} opacity={(x + y) % 3 ? 0.85 : 0.2} />))}
          <path d="M300 520 L384 330 H416 L500 520 Z" fill={light} opacity=".2" />
          <path d="M456 470 V300 H446 a10 10 0 0 1 20 0 V470 Z" fill={near} />
          <circle cx="446" cy="306" r="11" fill={light} />
          <circle cx="446" cy="306" r="42" fill={light} opacity=".22" />
          <path d="M376 470 C372 420 372 392 384 380 L378 372 H366 C368 366 376 364 382 363 C384 346 412 346 414 363 C420 364 428 366 430 372 H418 L412 380 C426 392 426 420 422 470 Z" fill={near} />
          <path d="M0 470 H800 V520 H0 Z" fill={near} />
          <path d="M130 60 l-14 44 M240 130 l-14 44 M350 30 l-14 44 M460 150 l-14 44 M560 50 l-14 44 M660 120 l-14 44 M300 210 l-14 44 M520 200 l-14 44 M720 40 l-14 44 M80 180 l-14 44" stroke="#dbe6e2" strokeWidth="2" opacity=".35" />
        </>
      );
    case 'baile':
      return (
        <>
          <path d="M60 520 V210 a64 64 0 0 1 128 0 V520 Z M612 520 V210 a64 64 0 0 1 128 0 V520 Z M286 520 V190 a114 114 0 0 1 228 0 V520 Z" fill={far} />
          <path d="M302 520 V194 a98 98 0 0 1 196 0 V520 Z" fill="#c77aa0" opacity=".4" />
          <path d="M400 0 V92" stroke={near} strokeWidth="4" />
          <path d="M336 118 Q400 156 464 118 M352 104 Q400 134 448 104" stroke={light} strokeWidth="5" fill="none" />
          {[336, 368, 400, 432, 464].map((x, i) => (
            <circle key={x} cx={x} cy={[112, 124, 130, 124, 112][i]} r="6" fill={light} />
          ))}
          <circle cx="400" cy="118" r="96" fill={light} opacity=".2" />
          <path d="M366 282 a15 15 0 1 1 1 0 Z M350 292 H382 L392 330 L384 352 L396 470 H340 L350 352 Z" fill={near} />
          <path d="M432 290 a14 14 0 1 1 1 0 Z M420 298 H446 L450 342 L486 470 H396 L418 342 Z" fill={near} />
          <path d="M380 308 L424 322 L422 332 L376 322 Z M446 308 L470 282 L476 288 L450 322 Z M352 300 L330 330 L336 336 L360 314 Z" fill={near} />
          <path d="M420 272 h26 v9 h-26 Z" fill={light} />
          <path d="M0 462 H800 V520 H0 Z" fill={near} />
          <path d="M350 486 H450 M320 502 H480" stroke={light} strokeWidth="3" opacity=".35" strokeLinecap="round" />
        </>
      );
    case 'mata':
      return (
        <>
          <ellipse cx="400" cy="250" rx="120" ry="160" fill="#a8c95a" opacity=".35" />
          <path d="M90 520 V0 H128 V520 Z M210 520 V0 H236 V520 Z M566 520 V0 H590 V520 Z M676 520 V0 H716 V520 Z" fill={far} />
          <path d="M250 520 C262 340 244 170 226 0 H286 C288 170 300 340 318 520 Z M492 520 C512 340 506 170 522 0 H584 C566 170 556 340 566 520 Z" fill={mid} />
          <path d="M286 90 Q350 150 320 250 M514 60 Q450 160 484 230" stroke={mid} strokeWidth="7" fill="none" />
          <path d="M384 300 C360 296 352 262 372 244 C370 262 380 262 380 240 C392 250 398 226 394 212 C412 226 416 244 412 252 C422 250 424 240 422 232 C440 256 434 292 416 300 Z" fill={light} />
          <path d="M380 296 C380 272 420 272 420 296 L426 340 L420 400 H406 L402 352 H398 L394 400 H380 L374 340 Z" fill={near} />
          <circle cx="392" cy="288" r="4" fill={light} />
          <circle cx="408" cy="288" r="4" fill={light} />
          <path d="M0 430 Q70 372 120 420 Q170 352 240 418 Q300 380 350 404 Q400 392 450 404 Q510 372 560 418 Q630 350 690 420 Q740 380 800 426 V520 H0 Z" fill={near} />
          <path d="M0 0 H800 V34 Q740 92 680 44 Q620 104 560 48 Q510 96 470 30 Q400 50 330 30 Q290 98 230 48 Q170 104 110 44 Q50 92 0 40 Z" fill={near} />
        </>
      );
    case 'trem':
      return (
        <>
          <circle cx="470" cy="110" r="44" fill={light} />
          <circle cx="340" cy="70" r="17" fill={light} opacity=".7" />
          <circle cx="396" cy="46" r="9" fill={light} opacity=".55" />
          <path d={ridge('0 250 100 170 200 250 290 190 380 270 500 200 610 260 700 180 800 240')} fill={far} />
          <path d="M0 520 V300 L120 290 L210 330 L250 520 Z M800 520 V280 L690 290 L600 330 L556 520 Z" fill={mid} />
          <path d="M0 322 H800 V344 H0 Z" fill={near} />
          <path d="M262 344 H278 V520 H262 Z M392 344 H408 V520 H392 Z M522 344 H538 V520 H522 Z" fill={near} />
          <path d="M278 400 A57 52 0 0 1 392 400 V344 H278 Z M408 400 A57 52 0 0 1 522 400 V344 H408 Z" fill={near} />
          <path d="M150 318 V268 H290 V318 Z M298 318 V268 H396 V318 Z M404 318 V254 H440 V276 H486 V252 H500 V276 H516 L530 318 Z" fill={near} />
          <path d="M164 280 h18 v16 h-18 Z M194 280 h18 v16 h-18 Z M224 280 h18 v16 h-18 Z M254 280 h18 v16 h-18 Z M310 280 h18 v16 h-18 Z M338 280 h18 v16 h-18 Z M366 280 h18 v16 h-18 Z M412 264 h18 v16 h-18 Z" fill={light} />
          <path d="M493 246 C486 226 506 222 498 204 C520 196 512 178 536 172 C566 166 586 180 620 168" stroke="#dbe6e2" strokeWidth="13" fill="none" opacity=".4" strokeLinecap="round" />
          <path d="M530 300 L660 284 V330 L530 312 Z" fill={light} opacity=".4" />
        </>
      );
  }
}

interface CoverArtProps {
  scene: CoverScene;
  imageUrl?: string;
  className?: string;
  /** Brilho animado, só na história em destaque. */
  alive?: boolean;
}

export const CoverArt: React.FC<CoverArtProps> = ({ scene, imageUrl, className = '', alive }) => {
  const id = useId();
  const [broken, setBroken] = React.useState<string>();
  const [sky, glow] = PALETTE[scene];
  if (imageUrl && broken !== imageUrl) {
    return <img src={imageUrl} alt="" loading="lazy" onError={() => setBroken(imageUrl)} className={`object-cover ${className}`} />;
  }
  return (
    <svg viewBox="0 0 800 520" preserveAspectRatio="xMidYMid slice" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={`${id}s`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={sky} />
          <stop offset=".75" stopColor={glow} />
        </linearGradient>
        <radialGradient id={`${id}g`}>
          <stop offset="0" stopColor={PALETTE[scene][5]} stopOpacity=".5" />
          <stop offset="1" stopColor={PALETTE[scene][5]} stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="800" height="520" fill={`url(#${id}s)`} />
      {['farol', 'estacao', 'trem', 'castelo'].includes(scene) &&
        STARS.map((s) => <circle key={`${s.x}-${s.y}`} cx={s.x} cy={s.y} r={s.r} fill="#fff" opacity=".6" />)}
      <circle cx="400" cy="210" r="270" fill={`url(#${id}g)`} className={alive ? 'lamp-glow' : undefined} />
      <Scene scene={scene} />
    </svg>
  );
};

const SCENE_HINTS: Array<[RegExp, CoverScene]> = [
  [/espa|sci|cient|cyber|futur|orbital|androide/i, 'estacao'],
  [/mar[ií]|ilha|porto|naufr|terror|horror|sombri/i, 'farol'],
  [/sert|cangaço|deserto|faroeste/i, 'sertao'],
  [/noir|urban|investig|policial|cidade|moderno/i, 'cidade'],
  [/romance|baile|intriga|corte|vampir/i, 'baile'],
  [/folclore|floresta|mata|selva|natur/i, 'mata'],
  [/assalto|trem|vapor|steam|aventura/i, 'trem'],
];

/** Mesas antigas não têm história vinculada: a capa sai do tema escrito pelo anfitrião. */
export const sceneForTheme = (theme: string): CoverScene => SCENE_HINTS.find(([re]) => re.test(theme))?.[1] ?? 'castelo';
