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
  if (url && failed !== url) {
    return <img src={url} alt="" onError={() => setFailed(url)} className={`shrink-0 object-cover object-top ${className}`} />;
  }
  const initials = name.split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center font-display font-semibold text-white ${className}`} style={{ backgroundColor: color || '#22383b' }}>
      {initials}
    </span>
  );
};
