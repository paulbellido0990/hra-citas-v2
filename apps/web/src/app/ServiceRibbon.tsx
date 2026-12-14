import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { Icon, type IconName } from '../shared/ui/Icon';

export interface ServiceCard {
  title: string;
  description: string;
  action: string;
  to: string;
  icon: IconName;
}

const INTERVAL_MS = 6000;
const TRANSITION_MS = 650;

export function ServiceRibbon({ services }: { services: readonly ServiceCard[] }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ index: 0, animate: false });
  const [visibleCount, setVisibleCount] = useState(1);
  const [reducedMotion, setReducedMotion] = useState(true);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pageHidden, setPageHidden] = useState(false);
  const count = services.length;

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updatePreference = () => setReducedMotion(preference.matches);
    updatePreference();
    preference.addEventListener('change', updatePreference);
    const updateVisibility = () => setPageHidden(document.hidden);
    updateVisibility();
    document.addEventListener('visibilitychange', updateVisibility);
    return () => {
      preference.removeEventListener('change', updatePreference);
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  useEffect(() => {
    if (!viewport.current) return;
    const update = () => {
      const width = viewport.current?.clientWidth ?? 0;
      setVisibleCount(width >= 1000 ? 3 : width >= 640 ? 2 : 1);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(viewport.current);
    return () => observer.disconnect();
  }, []);

  const running = !paused && !hovered && !focused && !pageHidden && !reducedMotion;
  useEffect(() => {
    if (!running || count < 2) return;
    const timer = window.setInterval(() => {
      setPosition((previous) => ({
        index: previous.index >= count ? 1 : previous.index + 1,
        animate: true,
      }));
    }, INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [running, count]);

  useEffect(() => {
    if (position.index !== count || focused) return;
    const timer = window.setTimeout(
      () => setPosition({ index: 0, animate: false }),
      reducedMotion ? 0 : TRANSITION_MS,
    );
    return () => window.clearTimeout(timer);
  }, [position.index, count, reducedMotion, focused]);

  function move(direction: -1 | 1) {
    setPosition((previous) => ({
      index: ((previous.index % count) + direction + count) % count,
      animate: !reducedMotion,
    }));
  }

  return (
    <section
      className="hra-service-ribbon"
      aria-roledescription="carrusel"
      aria-labelledby="hra-services-title"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className="hra-ribbon-header">
        <div>
          <span className="hra-eyebrow">UN ESPACIO PARA CADA TRÁMITE</span>
          <h2 id="hra-services-title">¿Cómo podemos acompañarte?</h2>
        </div>
        <div className="hra-ribbon-controls" role="group" aria-label="Controles de servicios">
          <button
            type="button"
            onClick={() => move(-1)}
            aria-label="Servicio anterior"
            aria-controls="hra-services-viewport"
          >
            <Icon name="arrow" className="rotate-180" />
          </button>
          <button
            type="button"
            className="hra-ribbon-pause"
            onClick={() => setPaused((value) => !value)}
            disabled={reducedMotion}
            aria-controls="hra-services-viewport"
          >
            {reducedMotion
              ? 'Sin movimiento automático'
              : paused
                ? 'Reanudar animación'
                : 'Pausar animación'}
          </button>
          <button
            type="button"
            onClick={() => move(1)}
            aria-label="Servicio siguiente"
            aria-controls="hra-services-viewport"
          >
            <Icon name="arrow" />
          </button>
        </div>
      </div>
      <div
        id="hra-services-viewport"
        className="hra-ribbon-viewport"
        ref={viewport}
        style={{ '--ribbon-visible': visibleCount } as CSSProperties}
      >
        <div
          className={`hra-ribbon-track${position.animate ? ' is-animated' : ''}`}
          style={{
            transform: `translateX(calc(-${position.index} * ((100% - (var(--ribbon-visible) - 1) * 20px) / var(--ribbon-visible) + 20px)))`,
          }}
        >
          {[...services, ...services].map((service, index) => {
            const visible = index >= position.index && index < position.index + visibleCount;
            return (
              <article
                key={`${service.title}-${index}`}
                className="hra-service-card"
                aria-hidden={!visible}
                inert={!visible}
                aria-label={`${(index % count) + 1} de ${count}`}
              >
                <Icon name={service.icon} />
                <h3>{service.title}</h3>
                <p>{service.description}</p>
                <Link to={service.to}>
                  {service.action}
                  <Icon name="arrow" />
                </Link>
              </article>
            );
          })}
        </div>
      </div>
      <p className="hra-ribbon-caption" aria-live={paused || focused ? 'polite' : 'off'}>
        {reducedMotion
          ? 'Recorre los servicios con las flechas.'
          : 'Avance cada 6 segundos · Se pausa al pasar el cursor o usar el teclado.'}
        <span aria-hidden="true">
          {(position.index % count) + 1} / {count}
        </span>
      </p>
    </section>
  );
}
