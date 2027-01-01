import React from 'react';
import { STORY_GENRES, type PublicStory } from '@rpg/shared';
import { Link } from '../lib/router';
import { CoverArt } from './CoverArt';
import { FavoriteButton } from './FavoriteButton';

export const genreLabel = (id: string): string => STORY_GENRES.find((g) => g.id === id)?.label ?? id;

export const StoryCard: React.FC<{ story: PublicStory; className?: string }> = ({ story, className = '' }) => (
  <div className={`relative ${className}`}>
  <Link to={`/historia/${story.id}`} className="group block">
    <div className="relative aspect-[3/4] overflow-hidden rounded-xl bg-raised">
      <CoverArt
        scene={story.coverScene}
        imageUrl={story.coverImageUrl}
        className="size-full transition-transform duration-500 group-hover:scale-105"
      />
      <div className="absolute -inset-x-px -bottom-px bg-gradient-to-t from-night via-night/80 to-transparent px-4 pt-20 pb-4">
        <h3 className="text-2xl leading-none text-white">{story.title}</h3>
      </div>
      {story.source === 'criada' && (
        <span className="absolute top-3 left-3 rounded-full bg-night/85 px-2.5 py-1 text-xs font-semibold text-lamp-soft">Sua história</span>
      )}
    </div>
    <p className="mt-3 line-clamp-2 text-sm text-slate-300">{story.tagline || story.premise}</p>
    <p className="mt-1 text-sm text-slate-400">{genreLabel(story.genre)}</p>
  </Link>
  <FavoriteButton id={story.id} title={story.title} className="absolute top-2 right-2" />
  </div>
);
