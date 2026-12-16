'use client';

import * as React from 'react';
import { ArrowUpIcon, ChevronDownIcon, PaperclipIcon, SquareIcon } from 'lucide-react';

import { Button } from '@openscout/ui/components/button';
import {
  InputGroup,
  InputGroupButton,
  InputGroupTextarea,
} from '@openscout/ui/components/input-group';
import { cn } from '@openscout/ui/lib/utils';

type PromptInputProps = React.ComponentProps<'form'>;

function PromptInput({ className, children, ...props }: PromptInputProps) {
  return (
    <form data-slot="prompt-input" className={cn('w-full', className)} {...props}>
      <InputGroup className="h-auto flex-col has-[>[data-align=block-end]]:h-auto">
        {children}
      </InputGroup>
    </form>
  );
}

type PromptInputTextareaProps = React.ComponentProps<'textarea'>;

function PromptInputTextarea({ className, value, onInput, ...props }: PromptInputTextareaProps) {
  const ref = React.useRef<HTMLTextAreaElement>(null);

  const resize = React.useCallback(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${element.scrollHeight}px`;
  }, []);

  React.useLayoutEffect(resize, [resize, value]);

  return (
    <InputGroupTextarea
      ref={ref}
      rows={1}
      value={value}
      onInput={(event) => {
        resize();
        onInput?.(event);
      }}
      className={cn('max-h-40 min-h-14 resize-none p-3', className)}
      {...props}
    />
  );
}

type PromptInputSubmitProps = Omit<
  React.ComponentProps<typeof InputGroupButton>,
  'type' | 'children'
> & {
  status?: 'ready' | 'submitted' | 'streaming' | 'error';
  onStop?: () => void;
};

function PromptInputSubmit({
  status = 'ready',
  onStop,
  className,
  ...props
}: PromptInputSubmitProps) {
  const busy = status === 'submitted' || status === 'streaming';

  return (
    <InputGroupButton
      type={busy ? 'button' : 'submit'}
      size="icon-sm"
      variant={busy ? 'secondary' : 'default'}
      aria-label={busy ? 'Stop' : 'Send'}
      className={cn('rounded-full', className)}
      onClick={busy ? onStop : undefined}
      {...props}
    >
      {busy ? <SquareIcon className="fill-current" /> : <ArrowUpIcon />}
    </InputGroupButton>
  );
}

type PromptInputAttachProps = Omit<React.ComponentProps<'input'>, 'type' | 'className'> & {
  onFiles?: (files: File[]) => void;
  onAttach?: () => void;
  className?: string;
};

function PromptInputAttach({
  onFiles,
  onAttach,
  className,
  onChange,
  multiple = true,
  ...props
}: PromptInputAttachProps) {
  const ref = React.useRef<HTMLInputElement>(null);

  return (
    <>
      <input
        ref={ref}
        type="file"
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          onChange?.(event);
          const files = event.target.files;
          if (files?.length) {
            onFiles?.(Array.from(files));
          }
          event.target.value = '';
        }}
        {...props}
      />
      <InputGroupButton
        type="button"
        size="icon-sm"
        variant="outline"
        aria-label="Attach files"
        className={cn('rounded-full', className)}
        onClick={() => {
          onAttach?.();
          ref.current?.click();
        }}
      >
        <PaperclipIcon />
      </InputGroupButton>
    </>
  );
}

function PromptInputModelSelector({ className, children, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="prompt-input-model-selector"
      className={cn(
        'flex items-center gap-1 text-sm text-muted-foreground [&>button]:text-foreground',
        className,
      )}
      {...props}
    >
      {children ?? (
        <>
          <span>Model</span>
          <ChevronDownIcon className="size-3.5" aria-hidden="true" />
        </>
      )}
    </div>
  );
}

type SuggestionProps = {
  children?: React.ReactNode;
  className?: string;
  disabled?: boolean;
  title?: string;
  type?: 'button' | 'submit' | 'reset';
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
};

function Suggestion({ className, ...props }: SuggestionProps) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn('h-auto justify-start rounded-full px-4 py-2 text-left', className)}
      {...props}
    />
  );
}

export {
  PromptInput,
  PromptInputAttach,
  PromptInputModelSelector,
  PromptInputSubmit,
  PromptInputTextarea,
  Suggestion,
};
export type {
  PromptInputAttachProps,
  PromptInputProps,
  PromptInputSubmitProps,
  PromptInputTextareaProps,
  SuggestionProps,
};
