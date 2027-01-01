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
  masmorra: ['#0f1b33', '#2f6f8f', '#1f3f5c', '#142a42', '#070f1c', '#8fe3ff'],
  mar: ['#124a63', '#ffb36b', '#1c6a7d', '#0f4558', '#06212d', '#ffe9b8'],
  neve: ['#22304f', '#9db8d2', '#5f7c9e', '#c9d8e6', '#101a30', '#ffd37a'],
  deserto: ['#2f6a78', '#ffe2b0', '#c99a6b', '#f0dcc0', '#3b2a2a', '#fff4dc'],
  escola: ['#1b2350', '#8d7bd6', '#3a3f86', '#272c63', '#10132f', '#ffe08a'],
  loja: ['#0b1420', '#1f5a5e', '#16303c', '#0f2230', '#060c14', '#9dffe0'],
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
    case 'masmorra':
      return (
        <>
          <path d="M0 0 H800 V520 H0 Z M170 520 V250 a230 200 0 0 1 460 0 V520 Z" fillRule="evenodd" fill={mid} />
          <path d="M170 520 V250 a230 200 0 0 1 460 0 V520 h-34 V256 a196 172 0 0 0 -392 0 V520 Z" fill={near} />
          <path d="M0 90 H190 M0 180 H168 M0 270 H168 M0 360 H168 M0 450 H168 M610 90 H800 M632 180 H800 M632 270 H800 M632 360 H800 M632 450 H800 M90 0 V90 M50 90 V180 M120 180 V270 M60 270 V360 M118 360 V450 M710 0 V90 M750 90 V180 M690 180 V270 M745 270 V360 M690 360 V450" stroke={near} strokeWidth="5" opacity=".7" />
          <ellipse cx="400" cy="300" rx="120" ry="150" fill={light} opacity=".22" />
          <path d="M338 520 V286 a62 70 0 0 1 124 0 V520 Z" fill={light} opacity=".55" />
          <path d="M346 330 H454 V348 H346 Z M334 356 H466 V376 H334 Z M318 386 H482 V410 H318 Z M298 420 H502 V448 H298 Z M272 458 H528 V520 H272 Z" fill={far} />
          <path d="M346 330 H454 M334 356 H466 M318 386 H482 M298 420 H502 M272 458 H528" stroke={light} strokeWidth="3" opacity=".7" />
          <path d="M384 404 C380 366 380 348 390 338 a13 13 0 1 1 20 0 C420 348 420 366 416 404 H406 L402 376 H398 L394 404 Z" fill={near} />
          <path d="M418 346 L436 330 L439 334 L422 356 Z" fill={near} />
          <path d="M437 332 C430 320 440 314 438 304 C450 314 450 326 441 333 Z" fill="#ffc46b" />
          <circle cx="439" cy="320" r="30" fill="#ffc46b" opacity=".3" />
        </>
      );
    case 'mar':
      return (
        <>
          <circle cx="400" cy="292" r="96" fill={light} />
          <path d="M40 120 Q120 96 200 120 M560 90 Q650 62 740 90 M120 176 Q190 158 260 176" stroke={light} strokeWidth="6" fill="none" opacity=".35" strokeLinecap="round" />
          <path d="M0 322 Q100 310 200 322 T400 322 T600 322 T800 322 V520 H0 Z" fill={far} />
          <path d="M90 318 V284 H110 V318 Z M100 246 L134 284 H100 Z M100 250 L74 284 H100 Z M650 316 V276 H668 V316 Z M659 240 L690 276 H659 Z" fill={mid} />
          <path d="M392 108 H398 V372 H392 Z M330 168 H336 V372 H330 Z M458 162 H464 V372 H458 Z" fill={near} />
          <path d="M398 122 Q456 168 398 214 Z M392 122 Q346 168 392 214 Z M398 224 Q470 282 398 340 Z M392 224 Q338 282 392 340 Z" fill={near} />
          <path d="M464 176 Q514 222 464 268 Z M464 276 Q522 314 464 350 Z M330 182 Q284 226 330 270 Z M330 278 Q278 314 330 352 Z" fill={near} />
          <path d="M398 108 V86 L434 97 Z" fill="#ff7a5c" />
          <path d="M264 360 H534 L566 332 L556 372 Q532 426 480 430 H330 Q282 424 264 360 Z" fill={near} />
          <path d="M318 384 h14 v12 h-14 Z M362 384 h14 v12 h-14 Z M406 384 h14 v12 h-14 Z M450 384 h14 v12 h-14 Z" fill={light} />
          <path d="M0 418 Q66 398 133 418 T266 418 T400 418 T533 418 T666 418 T800 418 V520 H0 Z" fill={mid} />
          <path d="M0 462 Q80 444 160 462 T320 462 T480 462 T640 462 T800 462 V520 H0 Z" fill={near} />
          <path d="M340 440 H460 M366 454 H434" stroke={light} strokeWidth="3" opacity=".5" strokeLinecap="round" />
        </>
      );
    case 'neve':
      return (
        <>
          <path d={ridge('0 290 90 200 170 260 300 130 410 250 520 150 640 260 730 190 800 250')} fill={far} />
          <path d="M300 130 L336 172 L312 164 L296 182 L276 156 Z M520 150 L556 188 L530 180 L512 198 L488 180 Z" fill={mid} />
          <path d="M0 400 Q200 340 400 372 T800 380 V520 H0 Z" fill={mid} />
          <path d="M304 388 V280 L400 214 L496 280 V388 Z" fill={near} />
          <path d="M288 292 L400 208 L512 292 L500 300 L400 228 L300 300 Z" fill="#edf3f8" />
          <path d="M448 232 V198 H470 V250 Z" fill={near} />
          <path d="M444 198 H474 V190 H444 Z" fill="#edf3f8" />
          <path d="M328 306 h24 v26 h-24 Z M448 306 h24 v26 h-24 Z M388 262 h24 v24 h-24 Z" fill={light} opacity=".28" />
          <path d="M386 388 V340 a14 14 0 0 1 28 0 V388 Z" fill={light} />
          <path d="M386 392 H414 L446 470 H354 Z" fill={light} opacity=".4" />
          <path d="M150 420 L190 300 L230 420 Z M164 360 L190 270 L216 360 Z M580 430 L628 290 L676 430 Z M598 360 L628 254 L658 360 Z M70 450 L106 346 L142 450 Z M690 460 L726 350 L762 460 Z" fill={near} />
          <path d="M0 448 Q180 404 400 446 T800 440 V520 H0 Z" fill="#edf3f8" />
          {STARS.map((s) => <circle key={`n${s.x}`} cx={s.x} cy={(s.y * 2.1) % 500} r={s.r * 2.4} fill="#fff" opacity=".8" />)}
        </>
      );
    case 'deserto':
      return (
        <>
          <circle cx="520" cy="150" r="52" fill={light} />
          <path d="M214 168 a34 34 0 0 1 62 -18 a42 42 0 0 1 78 10 a28 28 0 0 1 4 56 H218 a25 25 0 0 1 -4 -48 Z" fill="#fff" opacity=".92" />
          <path d="M236 232 l-8 26 M270 232 l-8 26 M304 232 l-8 26 M338 232 l-8 26" stroke="#fff" strokeWidth="4" opacity=".6" strokeLinecap="round" />
          <path d={ridge('0 340 130 318 210 268 330 268 380 330 540 334 610 290 720 290 800 330')} fill={far} />
          <path d="M0 352 H800 V520 H0 Z" fill={mid} />
          <path d="M360 352 H440 L640 520 H160 Z" fill={far} opacity=".45" />
          <path d="M398 366 V384 M396 400 V426 M394 444 V486" stroke={light} strokeWidth="7" />
          <path d="M296 420 V350 H396 V420 Z M402 420 V372 H440 L462 396 H486 V420 Z" fill={near} />
          <path d="M290 420 H492 V430 H290 Z" fill={near} />
          <circle cx="324" cy="432" r="18" fill={near} /><circle cx="366" cy="432" r="18" fill={near} /><circle cx="456" cy="432" r="18" fill={near} />
          <circle cx="324" cy="432" r="7" fill={far} /><circle cx="366" cy="432" r="7" fill={far} /><circle cx="456" cy="432" r="7" fill={far} />
          <path d="M412 380 H436 L450 396 H412 Z" fill={light} />
          <path d="M308 350 V334 H340 V350 Z M350 350 V340 H384 V350 Z" fill={near} />
          <path d="M486 404 L600 388 V424 L486 412 Z" fill={light} opacity=".5" />
          <path d="M0 470 Q100 456 220 480 T480 492 T800 470 V520 H0 Z" fill={near} opacity=".85" />
        </>
      );
    case 'escola':
      return (
        <>
          <circle cx="400" cy="150" r="96" fill={light} opacity=".92" />
          <circle cx="372" cy="128" r="14" fill="#e5bd63" opacity=".5" /><circle cx="430" cy="176" r="20" fill="#e5bd63" opacity=".4" />
          <path d={ridge('0 380 120 340 240 372 400 330 560 370 690 336 800 376')} fill={far} />
          <path d="M296 430 V300 H286 L322 214 L358 300 H348 V430 Z M452 430 V276 H442 L478 180 L514 276 H504 V430 Z" fill={mid} />
          <path d="M340 430 V322 L400 262 L460 322 V430 Z" fill={near} />
          <path d="M322 214 V190 L344 198 L322 206 Z M478 180 V156 L500 164 L478 172 Z" fill={light} />
          <path d="M314 320 h16 v26 h-16 Z M470 300 h16 v28 h-16 Z M470 350 h16 v28 h-16 Z" fill={light} />
          <circle cx="400" cy="324" r="16" fill={light} /><path d="M400 313 V324 L408 329" stroke={near} strokeWidth="3" fill="none" />
          <path d="M384 430 V382 a16 16 0 0 1 32 0 V430 Z" fill={light} opacity=".85" />
          {[[306, 120], [512, 96], [352, 56]].map(([x, y]) => (
            <path key={x} d={`M${x} ${y} q12 -10 24 0 q12 -10 24 0 v16 q-12 -10 -24 0 q-12 -10 -24 0 Z`} fill="#fff" opacity=".85" />
          ))}
          <path d="M0 436 Q200 410 400 428 T800 432 V520 H0 Z" fill={near} />
          <path d="M384 430 H416 L452 520 H348 Z" fill={light} opacity=".22" />
        </>
      );
    case 'loja':
      return (
        <>
          <path d="M0 520 V210 H90 V160 H180 V230 H250 V130 H330 V200 H470 V150 H560 V220 H640 V120 H730 V200 H800 V520 Z" fill={far} />
          <ellipse cx="400" cy="330" rx="260" ry="130" fill={light} opacity=".16" />
          <path d="M252 420 V240 H548 V420 Z" fill={near} />
          <path d="M244 232 H556 V264 H244 Z" fill="#ff5f7a" />
          <path d="M244 264 H556 V272 H244 Z" fill={light} />
          <path d="M268 284 H368 V404 H268 Z M432 284 H532 V404 H432 Z M376 284 H424 V420 H376 Z" fill={light} opacity=".82" />
          <path d="M268 322 H368 M268 360 H368 M432 322 H532 M432 360 H532" stroke={mid} strokeWidth="5" />
          {[276, 292, 308, 324, 340, 440, 456, 472, 488, 504].flatMap((x, i) => [306, 344, 384].map((y, j) => (
            <rect key={`${x}${y}`} x={x} y={y} width="10" height="14" fill={['#ff5f7a', '#ffcf6e', '#2f6f8f'][(i + j) % 3]} />
          )))}
          <path d="M386 420 C384 380 384 352 392 342 a12 12 0 1 1 16 0 C416 352 416 380 414 420 Z" fill={near} />
          <path d="M0 420 H800 V520 H0 Z" fill={near} />
          <path d="M268 424 H532 L590 520 H210 Z" fill={light} opacity=".2" />
          <path d="M130 60 l-14 44 M240 130 l-14 44 M350 30 l-14 44 M460 110 l-14 44 M560 50 l-14 44 M660 120 l-14 44 M300 170 l-14 44 M520 180 l-14 44 M720 40 l-14 44 M80 180 l-14 44" stroke="#dbe6e2" strokeWidth="2" opacity=".35" />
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
      {['farol', 'estacao', 'trem', 'castelo', 'escola'].includes(scene) &&
        STARS.map((s) => <circle key={`${s.x}-${s.y}`} cx={s.x} cy={s.y} r={s.r} fill="#fff" opacity=".6" />)}
      <circle cx="400" cy="210" r="270" fill={`url(#${id}g)`} className={alive ? 'lamp-glow' : undefined} />
      <Scene scene={scene} />
    </svg>
  );
};

const SCENE_HINTS: Array<[RegExp, CoverScene]> = [
  [/espa|sci|cient|cyber|futur|orbital|androide/i, 'estacao'],
  [/escola|academia|aprendiz/i, 'escola'],
  [/masmorra|calabou|dungeon|caverna/i, 'masmorra'],
  [/pirata|navio|corsári|oceano/i, 'mar'],
  [/neve|inverno|gelo|ártic/i, 'neve'],
  [/apocal|deserto|sucata/i, 'deserto'],
  [/mar[ií]|ilha|porto|naufr|terror|horror|sombri/i, 'farol'],
  [/sert|cangaço|faroeste/i, 'sertao'],
  [/noir|urban|investig|policial|cidade|moderno/i, 'cidade'],
  [/romance|baile|intriga|corte|vampir/i, 'baile'],
  [/folclore|floresta|mata|selva|natur/i, 'mata'],
  [/assalto|trem|vapor|steam|aventura/i, 'trem'],
];

/** Mesas antigas não têm história vinculada: a capa sai do tema escrito pelo anfitrião. */
export const sceneForTheme = (theme: string): CoverScene => SCENE_HINTS.find(([re]) => re.test(theme))?.[1] ?? 'castelo';
