import { memo, useLayoutEffect, useRef, type CSSProperties } from 'react';
import type { CardDef } from '../engine/types';
import { cardImage, useImagesVersion } from '../data/images';
import { COLORS, FAMILY_ICONS, PLACEHOLDER_HILLS, RARITY_COLORS, cardFamily, cardKind, cardPalette, cardReaction, nameSizeEm, sanitizeRichText } from './cardStyle';

export interface CardStats {
  attack: number;
  health: number;
  /** Statistiques de la carte : servent à colorer celles qui ont changé en partie. */
  baseHealth?: number;
  baseAttack?: number;
}

interface Props {
  def: CardDef;
  /** Largeur de la carte en px (tout le reste suit). */
  size: number;
  /** Statistiques actuelles en partie (sinon celles de la carte). */
  stats?: CardStats;
  className?: string;
}

const AttackIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="gw-statIcon"><path d="M14.5 17.5 3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4M19 21l2-2" /></svg>
);
const HealthIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="gw-statIcon"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10Z" /></svg>
);

const statClass = (value: number, base: number | undefined) =>
  base === undefined || value === base ? '' : value < base ? ' is-lower' : ' is-higher';

/** Une carte au format de la charte graphique (même rendu que cardMarkup() du deckbuilder). */
export const CardView = memo(function CardView({ def, size, stats, className = '' }: Props) {
  useImagesVersion();
  const image = def.image ?? cardImage(def.id);
  const pal = cardPalette(def);
  const isHero = def.type === 'Héros';
  const kind = cardKind(def);
  const family = FAMILY_ICONS[cardFamily(def)];
  const reaction = cardReaction(def);
  const element = COLORS[def.color] ?? COLORS.Gris;
  const attack = stats?.attack ?? def.attack;
  const health = stats?.health ?? def.health;
  const textRef = useRef<HTMLDivElement>(null);
  // Texte trop long : on réduit la police jusqu'à ce qu'il tienne en entier dans la carte.
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const fit = () => {
      let f = 1;
      el.style.fontSize = '';
      while (el.scrollHeight > el.clientHeight + 1 && f > 0.5) { f -= 0.04; el.style.fontSize = `${f}em`; }
    };
    fit();
    let alive = true;
    document.fonts?.ready.then(() => alive && fit());
    return () => { alive = false; };
  }, [def.text, size, def.showAttack, def.showHealth]);
  const statCount = (def.showAttack ? 1 : 0) + (def.showHealth ? 1 : 0);
  const vars = {
    '--size': `${size}px`, '--el': pal.el, '--el-light': pal.light, '--el-tint': pal.tint,
    '--el-text-top': pal.textTop, '--el-text-bottom': pal.textBottom,
    '--sky-top': pal.skyTop, '--sky-bottom': pal.skyBottom,
    '--el-pale': pal.pale, '--ink-dark': pal.inkDark, '--ink-mid': pal.inkMid, '--ink-light': pal.inkLight,
  } as CSSProperties;
  const variant = `gw ${def.fullArt ? 'gw--full' : 'gw--normal'}${isHero ? ' gw--hero' : ''}${kind ? ` gw--${kind}` : ''}${statCount ? ` gw--stats-${statCount}` : ''}`;

  return (
    <div className={`card ${size < 170 ? 'card--small ' : ''}${className}`} style={vars}>
      <div className={variant}>
        <div className="gw-body">
          <div className="gw-art" style={image ? { backgroundImage: `url("${image.replace(/["\\\n\r]/g, '')}")` } : undefined}>
            {!image && (
              <svg className="gw-placeholder" viewBox="0 0 300 250" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
                <circle cx="214" cy="92" r="24" fill={pal.sun} opacity=".85" />
                <path d={PLACEHOLDER_HILLS[0]} fill={pal.hillFar} />
                <path d={PLACEHOLDER_HILLS[1]} fill={pal.hillMid} />
                <path d={PLACEHOLDER_HILLS[2]} fill={pal.hillNear} />
              </svg>
            )}
          </div>
          <div className="gw-shade" aria-hidden="true" />
          <div className="gw-head">
            {def.showSpire && <div className="gw-cost" title="Coût en Volonté"><span>{def.spire}</span></div>}
            <h3 className="gw-name" style={{ fontSize: `max(var(--card-name-min,0px),${nameSizeEm(def.name, def.fullArt)}em)` }}>{def.name}</h3>
            {!isHero && (reaction ? (
              <div className="gw-el gw-react" title={`Réaction (tour adverse) : ${reaction.text}`}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={reaction.icon} /></svg><b>{reaction.value}</b>
              </div>
            ) : (
              <div className="gw-el" title={`Élément ${element.element}`}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={element.icon} /></svg>
              </div>
            ))}
          </div>
          <div className="gw-rules">
            <div className="gw-type">
              {family && <svg className="gw-quill" viewBox="0 0 24 24" aria-hidden="true"><title>{family.title}</title><path d={family.icon} /></svg>}
              <span className="gw-typeName">{def.type}</span>
              {def.subtype && <><span className="gw-sep">·</span><span className="gw-subtype">{def.subtype}</span></>}
              <span className="gw-rarity" style={{ background: RARITY_COLORS[def.rarity] ?? RARITY_COLORS.Commun }} title={`Rareté ${def.rarity}`} />
            </div>
            <div className="gw-text" ref={textRef} dangerouslySetInnerHTML={{ __html: sanitizeRichText(def.text) }} />
          </div>
          <div className="gw-foot">
            {statCount > 0 && (
              <span className="gw-stats">
                {def.showAttack && <span className={`gw-stat gw-stat--attack${statClass(attack, stats?.baseAttack)}`} title="Attaque"><AttackIcon />{attack}</span>}
                {def.showHealth && <span className={`gw-stat gw-stat--health${statClass(health, stats?.baseHealth)}`} title="Points de vie"><HealthIcon />{health}</span>}
              </span>
            )}
          </div>
        </div>
        <span className="gw-set">{def.set}</span>
      </div>
    </div>
  );
});

/** Dos de carte (deck, main adverse, Ultime joué). */
export function CardBack({ size, className = '', label = 'GB' }: { size: number; className?: string; label?: string }) {
  return (
    <div className={`card card-back ${className}`} style={{ '--size': `${size}px` } as CSSProperties}>
      <div className="card-backInner"><span>{label}</span></div>
    </div>
  );
}
