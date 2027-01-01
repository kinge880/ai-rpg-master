import React from 'react';
import { Heart } from 'lucide-react';
import { toggleFavorite, useProfile } from '../lib/profile';

export const FavoriteButton: React.FC<{ id: string; title: string; className?: string }> = ({ id, title, className = '' }) => {
  const on = useProfile().favorites.includes(id);
  return (
    <button type="button" aria-pressed={on} aria-label={on ? `Tirar ${title} das favoritas` : `Guardar ${title} nas favoritas`} onClick={() => toggleFavorite(id)} className={`grid size-11 place-items-center rounded-full bg-night/80 text-white hover:text-ember aria-pressed:text-ember ${className}`}>
      <Heart className={`size-5 ${on ? 'fill-current' : ''}`} />
    </button>
  );
};
