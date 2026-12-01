import { TOURISM_PURPOSES } from '../../types/admin';
import { inputClass } from './shared';

export function TourismPurposeSelect({ value, onChange, filter = false, disabled }: {
  value: string; onChange: (value: string) => void; filter?: boolean; disabled?: boolean;
}) {
  const label = filter ? 'Filtrar por classificação turística' : 'Classificação turística';
  return <label className="block text-xs font-semibold">{label}
    <select aria-label={label} className={`${inputClass} mt-1`} value={value} disabled={disabled}
      onChange={event => onChange(event.target.value)}>
      <option value="">{filter ? 'Todas as classificações' : 'Sem classificação'}</option>
      {TOURISM_PURPOSES.map(purpose => <option key={purpose.id} value={purpose.id}>{purpose.label}</option>)}
    </select>
  </label>;
}
