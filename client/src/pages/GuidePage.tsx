import React from 'react';
import { Link } from '../lib/router';
import { Die } from '../play/RollStage';

const Topic: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <details className="group border-b border-line">
    <summary className="flex min-h-14 list-none items-center justify-between gap-4 py-3 font-display text-xl font-semibold [&::-webkit-details-marker]:hidden">
      {title}<span aria-hidden="true" className="text-2xl text-lamp transition-transform group-open:rotate-45">+</span>
    </summary>
    <div className="max-w-[62ch] space-y-3 pb-5 text-slate-200">{children}</div>
  </details>
);

const STEPS = [
  ['Escolha uma história', 'Pegue uma pronta, sorteie ou escreva a sua com a IA.'],
  ['Escolha quem você é', 'Um herói pronto leva dois toques. Criar o seu leva uns minutos.'],
  ['Diga o que você faz', 'Escreva como se contasse a um amigo. O Mestre narra o que acontece.'],
];

export const GuidePage: React.FC = () => (
  <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
    <h1 className="text-4xl sm:text-5xl">Como jogar</h1>
    <p className="mt-3 max-w-[60ch] text-lg text-slate-300">Você não precisa saber nenhuma regra. O Mestre é uma IA: ele conta a história, interpreta os personagens e cuida dos números.</p>

    <ol className="mt-8 space-y-5">
      {STEPS.map(([title, text], i) => (
        <li key={title} className="flex gap-5">
          <span aria-hidden="true" className="w-8 shrink-0 font-display text-5xl leading-none font-semibold text-lamp">{i + 1}</span>
          <div><h2 className="text-2xl leading-tight">{title}</h2><p className="text-slate-300">{text}</p></div>
        </li>
      ))}
    </ol>

    <section className="mt-12 flex items-center gap-5 rounded-2xl bg-panel p-5">
      <Die die="d20" value="20" className="size-20" />
      <div>
        <h2 className="text-2xl">Quando o dado aparece</h2>
        <p className="mt-1 text-slate-300">Se algo pode dar errado, o Mestre pede um teste. Você toca em rolar, o sistema soma seu bônus e a história segue pelo resultado.</p>
      </div>
    </section>

    <section className="mt-12">
      <h2 className="text-3xl">Dúvidas comuns</h2>
      <div className="mt-3 border-t border-line">
        <Topic title="Fazer, Falar, Grupo ou Perguntar?">
          <p><strong>Fazer</strong> descreve uma ação: “Abro a porta devagar”. <strong>Falar</strong> é a voz do seu personagem. Com amigos, <strong>Grupo</strong> serve para combinar o plano sem gastar a vez. <strong>Perguntar</strong> tira uma dúvida com o Mestre sem gastar sua vez.</p>
        </Topic>
        <Topic title="O que os resultados significam?">
          <p>Sucesso: você consegue. Sucesso com custo: consegue, mas paga alguma coisa. Falha com complicação: não consegue, e a situação muda. Um 20 no dado sempre dá certo, e um 1 sempre complica.</p>
        </Topic>
        <Topic title="Como funciona o combate?">
          <p>Cada um age na sua vez. Toque em um inimigo sugerido para atacar e role o seu dado, ou escreva outra ideia: empurrar, negociar, fugir. O mapa mostra onde cada um está.</p>
        </Topic>
        <Topic title="Vida, energia e morte">
          <p>Vida em zero derruba o personagem, que precisa de socorro. Energia paga as habilidades especiais. As duas voltam com itens e descanso: diga ao Mestre que o grupo quer parar. Um respiro recupera parte, uma noite recupera tudo, mas o perigo não espera. Em combate não dá para descansar.</p>
        </Topic>
        <Topic title="Missões, experiência e nível">
          <p>Missões dão experiência, ouro e itens. Ao subir de nível você ganha 2 pontos para melhorar atributos e escolhe uma habilidade nova entre três, na ficha.</p>
        </Topic>
        <Topic title="O Mestre se esqueceu de algo">
          <p>No Códice, a aba <strong>Mundo</strong> lista promessas, dívidas, alianças e mortes. Corrija o que estiver errado e fixe o que não pode ser esquecido. Cada item mostra quem sabe, e quem não estava lá não comenta.</p>
        </Topic>
        <Topic title="Não gostei do rumo da cena">
          <p>Jogando sozinho, toque em <strong>Outra versão</strong> para o Mestre narrar de novo, ou em <strong>Desfazer</strong> para mudar o que você fez. Só não vale depois de rolar um dado. Em grupo, quem decide é o anfitrião.</p>
          <p>Se a cena incomodar, toque em <strong>Parar a cena</strong>, em Ajustes. A mesa inteira para, ninguém fica sabendo quem pediu, e o Mestre pode mudar de assunto.</p>
          <p>Para algo permanente, como “cenas curtas” ou “sem aranhas”, use os lembretes ao Mestre, em Ajustes.</p>
        </Topic>
        <Topic title="Modo RPG e modo história">
          <p>No modo RPG os dados decidem os riscos. No modo história não há dados nem combate por turnos. O Mestre decide se você consegue, se consegue pagando um preço ou se não consegue, e o resultado aparece embaixo da cena.</p>
          <p>Nele também existe <strong>Contar</strong>: o que você escrever ali já aconteceu, e o Mestre continua dali. Só não vale decidir pelo personagem de outra pessoa.</p>
        </Topic>
        <Topic title="Como jogar com amigos?">
          <p>Comece a história escolhendo “Com amigos”. O painel mostra um QR Code e um código de sala. Em casa, todos usam a mesma rede do computador do anfitrião.</p>
          <p>Para quem está longe, o anfitrião cria um link em <strong>Jogar de fora de casa</strong>, no painel. O link deixa de valer quando ele desliga.</p>
        </Topic>
        <Topic title="Estou sozinho. Dá para ter ajuda?">
          <p>Na ficha, toque em <strong>Chamar um companheiro</strong>. A IA cuida dele: luta na vez dele e dá apoio, mas as decisões são suas.</p>
          <p>Em grupo, cada um pode permitir em Ajustes que a IA cuide do seu personagem quando sair. Sem essa permissão, ninguém joga por você.</p>
        </Topic>
        <Topic title="Como a história termina?">
          <p>Em Ajustes, toque em <strong>Encerrar a história</strong>. Em grupo, todos precisam concordar. O Mestre escreve o epílogo e o destino de cada herói, e você pode reescrever o do seu. O livro em PDF, com texto e imagens, fica para baixar a qualquer momento.</p>
        </Topic>
        <Topic title="Dá para usar a TV?">
          <p>Sim. No navegador da TV, abra o endereço do anfitrião com <strong>/tv</strong> no fim e digite o código da sala. Ela mostra a cena, o mapa e o grupo, sem segredos de ninguém. Com o som ligado nela, os celulares ficam em silêncio.</p>
        </Topic>
        <Topic title="O microfone do celular não abre">
          <p>O navegador só libera o microfone em endereço seguro. Toque no botão do microfone e em <strong>Abrir o endereço seguro</strong>. O aviso que aparece na primeira vez é esperado: o certificado é do computador do anfitrião.</p>
        </Topic>
      </div>
    </section>

    <div className="mt-10 flex flex-wrap gap-3">
      <Link to="/historia/primeiro-degrau" className="btn btn-primary px-6 text-base">Jogar a história de estreia</Link>
      <Link to="/explorar" className="btn btn-quiet">Ver todas</Link>
    </div>
  </div>
);
