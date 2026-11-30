import { forwardRef } from 'react';
import { simulationLabel } from './referrals.api';

export function ReferralSimulationLabel() {
  return (
    <p className="border-l-4 border-sky-800 bg-sky-50 px-3 py-2 text-sky-950">{simulationLabel}</p>
  );
}

export const ReferralValidationMessage = forwardRef<
  HTMLParagraphElement,
  { id: string; text: string }
>(function ReferralValidationMessage({ id, text }, ref) {
  return (
    <p ref={ref} id={id} role="alert" tabIndex={-1} className="font-semibold text-red-800">
      {text}
    </p>
  );
});
