import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@openscout/ui/components/select';

export interface OptionsSelectOption {
  value: string;
  label: string;
}

export interface OptionsSelectProps {
  value: string;
  options: readonly OptionsSelectOption[];
  onChange: (value: string) => void;
}

const EMPTY_VALUE = '__openscout-options-empty-select__';

/** Options-page select built from the shared shadcn Select primitives. */
export function OptionsSelect({ value, options, onChange }: OptionsSelectProps) {
  const items = options.map((option) => ({
    value: option.value === '' ? EMPTY_VALUE : option.value,
    label: option.label,
  }));

  return (
    <Select
      items={items}
      value={value === '' ? EMPTY_VALUE : value}
      onValueChange={(next) => {
        onChange(typeof next === 'string' && next !== EMPTY_VALUE ? next : '');
      }}
    >
      <SelectTrigger className="h-8 w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
