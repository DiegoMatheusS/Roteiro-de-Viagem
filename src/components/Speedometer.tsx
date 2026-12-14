import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { DeviceLocation } from '../services/locationService';
import { useRoadSpeedLimit } from '../hooks/useRoadSpeedLimit';
import { classifySpeed, type SpeedState } from '../services/roadSpeedLimit';
import { useDrivingPreferences } from '../hooks/useDrivingPreferences';
import { playSpeedAlert, shouldSoundSpeedAlert } from '../services/speedAlertSound';
import { readVoicePreference } from '../services/voicePreference';
import { speakGuidance } from '../services/voiceGuidanceSpeech';
import { eventPhrase } from '../services/ruavoVoiceClips';

type Props = {
  position: DeviceLocation | null;
  className?: string;
  style?: CSSProperties;
};

const variants: Record<SpeedState, string> = {
  neutral: 'rdv-speedometer--neutral',
  normal: 'rdv-speedometer--normal',
  attention: 'rdv-speedometer--attention',
  excess: 'rdv-speedometer--excess'
};

export function Speedometer({ position, className = '', style }: Props) {
  const speed = position?.speedMetersPerSecond != null &&
    Number.isFinite(position.speedMetersPerSecond) &&
    Date.now() - position.timestamp <= 15000
    ? position.speedMetersPerSecond * 3.6 : null;
  const limit = useRoadSpeedLimit(position);
  const { preferences } = useDrivingPreferences();
  const calculatedState = classifySpeed(speed, limit, preferences.speedToleranceKmh);
  const lastAlertAt = useRef<number | null>(null);
  useEffect(() => {
    if (calculatedState !== 'excess') { lastAlertAt.current = null; return; }
    if (!preferences.speedAlertSound) return;
    const now = Date.now();
    if (shouldSoundSpeedAlert(true, lastAlertAt.current, now)) {
      // The voice warns once when the excess starts; the beeps keep repeating.
      const first = lastAlertAt.current === null;
      lastAlertAt.current = now; playSpeedAlert();
      if (first && readVoicePreference()) window.setTimeout(() => speakGuidance(eventPhrase('acima_limite_velocidade')), 700);
    }
  }, [calculatedState, preferences.speedAlertSound, position?.timestamp]);
  const [settledState, setSettledState] = useState<SpeedState>('neutral');

  useEffect(() => {
    // Excesso deve acender imediatamente; saída do excesso aguarda estabilização
    // de uma leitura do GPS para evitar cintilação nas pequenas oscilações.
    if (calculatedState === 'excess' || calculatedState === 'neutral') {
      setSettledState(calculatedState);
      return;
    }
    const timer = window.setTimeout(() => setSettledState(calculatedState), 650);
    return () => window.clearTimeout(timer);
  }, [calculatedState]);
  const state = calculatedState === 'excess' || calculatedState === 'neutral'
    ? calculatedState : settledState;
  const displayed = speed === null ? '—' :
    Math.max(0, calculatedState === 'excess' ? Math.ceil(speed) : Math.round(speed));
  const label = speed === null ? 'Velocidade indisponível' :
    'Velocidade atual: ' + displayed + ' quilômetros por hora' +
    (limit === null ? '. Limite da via indisponível.' :
      '. Limite informado no OpenStreetMap: ' + limit + ' quilômetros por hora.' +
      (state === 'excess' ? ' Acima do limite informado.' :
        state === 'attention' ? ' Próximo do limite.' : ''));
  return (
    <div role="status" aria-label={`Velocímetro. ${label}`}
      title={limit === null ? 'Limite da via indisponível' : 'Limite cadastrado no OpenStreetMap: ' + limit + ' km/h. Confira a sinalização.'}
      style={style}
      className={['rdv-speedometer', variants[state], className].join(' ')}>
      <strong className="rdv-speedometer__number">{displayed}</strong>
      <span className="rdv-speedometer__unit">km/h</span>
      {limit !== null && <span aria-hidden="true" className="rdv-speedometer__limit">máx. {limit}</span>}
    </div>
  );
}
