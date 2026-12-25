/**
 * The <option>s of a model picker, in groups (Free, your OpenRouter key, your
 * Google AI Studio key, this computer). One group is shown as a plain list.
 */
import { pickerGroups, type PickerOption } from '../../services/agentModels';

export function ModelOptions({ options }: { options: readonly PickerOption[] }) {
  const row = (o: PickerOption) => (
    <option key={o.id} value={o.id} title={o.title} disabled={o.disabled}>
      {o.label}
    </option>
  );
  return (
    <>
      {pickerGroups(options).map((g) =>
        g.label === null ? (
          g.options.map(row)
        ) : (
          <optgroup key={g.group} label={g.label}>
            {g.options.map(row)}
          </optgroup>
        ),
      )}
    </>
  );
}
