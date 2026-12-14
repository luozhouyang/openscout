import { Label } from '@product-scout/ui/components/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@product-scout/ui/components/select';
import { cn } from '@product-scout/ui/lib/utils';
import type { ReactNode } from 'react';

/** Placeholder value used internally so an empty option can be selected. */
const EMPTY_VALUE = '__product-scout-empty-select__';

export interface SelectOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
}

export interface SelectFieldProps {
  id: string;
  label: ReactNode;
  value: string;
  options: readonly SelectOption[];
  onValueChange: (value: string) => void;
  /** Rendered as a disabled first option when no empty option is supplied. */
  placeholder?: string;
  disabled?: boolean;
  hint?: ReactNode;
  hintId?: string;
  error?: ReactNode;
  errorId?: string;
  invalid?: boolean;
  className?: string;
  triggerClassName?: string;
}

/**
 * Labelled select built from the shared shadcn Select primitives.
 *
 * Base UI Select is not a native form control, so the label points at the
 * trigger button by id and hints/errors are wired through aria-describedby.
 * Empty strings round-trip through an internal sentinel because Base UI treats
 * an empty value as "no selection".
 */
export function SelectField({
  id,
  label,
  value,
  options,
  onValueChange,
  placeholder,
  disabled = false,
  hint,
  hintId,
  error,
  errorId,
  invalid = false,
  className,
  triggerClassName,
}: SelectFieldProps) {
  const describedBy = [
    hint === undefined ? undefined : hintId,
    error === undefined ? undefined : errorId,
  ]
    .filter((candidate): candidate is string => candidate !== undefined)
    .join(' ');

  const hasEmptyOption = options.some((option) => option.value === '');
  const resolvedOptions =
    placeholder !== undefined && !hasEmptyOption
      ? [{ value: '', label: placeholder, disabled: true }, ...options]
      : options;

  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <Label htmlFor={id} className={disabled ? 'opacity-60' : undefined}>
        {label}
      </Label>
      <Select
        value={value === '' ? EMPTY_VALUE : value}
        onValueChange={(next) => {
          onValueChange(typeof next === 'string' && next !== EMPTY_VALUE ? next : '');
        }}
      >
        <SelectTrigger
          id={id}
          className={cn('w-full', triggerClassName)}
          disabled={disabled}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy === '' ? undefined : describedBy}
        >
          <SelectValue>
            {(selected) => {
              const current = resolvedOptions.find(
                (option) => (option.value === '' ? EMPTY_VALUE : option.value) === selected,
              );
              return current?.label ?? placeholder ?? '';
            }}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          {resolvedOptions.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value === '' ? EMPTY_VALUE : option.value}
              {...(option.disabled === undefined ? {} : { disabled: option.disabled })}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint === undefined ? null : (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error === undefined ? null : (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
