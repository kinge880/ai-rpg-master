import React, { useState } from 'react';

interface PortraitProps {
  name: string;
  url?: string;
  color?: string;
  className?: string;
}

/** Retrato do personagem. Sem imagem, ou se ela não carregar, mostra as iniciais. */
export const Portrait: React.FC<PortraitProps> = ({ name, url, color, className = 'size-11 rounded-lg text-lg' }) => {
  const [failed, setFailed] = useState<string>();
  const initials = name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();
  return (
    <span aria-hidden="true" className={`relative grid shrink-0 place-items-center overflow-hidden font-display font-semibold text-white ${className}`} style={{ backgroundColor: color || '#22383b' }}>
      {initials}
      {/* As iniciais ficam por baixo enquanto o retrato carrega. */}
      {url && failed !== url && <img src={url} alt="" onError={() => setFailed(url)} className="absolute inset-0 size-full object-cover object-top" />}
    </span>
  );
};
