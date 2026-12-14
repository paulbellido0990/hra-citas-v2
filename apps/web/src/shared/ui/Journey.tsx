import { Icon } from './Icon';

export function Journey({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol className="hra-journey" aria-label="Pasos de la reserva">
      {['Elige tu atención', 'Revisa y confirma', 'Tu ticket'].map((label, index) => (
        <li
          key={label}
          className={
            index + 1 < current ? 'is-complete' : index + 1 === current ? 'is-current' : ''
          }
          aria-current={index + 1 === current ? 'step' : undefined}
        >
          <span>{index + 1 < current ? <Icon name="check" /> : index + 1}</span>
          <strong>{label}</strong>
        </li>
      ))}
    </ol>
  );
}
