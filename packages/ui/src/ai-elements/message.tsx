'use client';

import * as React from 'react';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { Streamdown } from 'streamdown';
import { cjk } from '@streamdown/cjk';
import { code } from '@streamdown/code';
import { math } from '@streamdown/math';
import { mermaid } from '@streamdown/mermaid';

import { Bubble, BubbleContent } from '@openscout/ui/components/bubble';
import { Button } from '@openscout/ui/components/button';
import {
  Message as MessageRoot,
  MessageContent as MessageContentRoot,
  MessageFooter,
} from '@openscout/ui/components/message';
import { cn } from '@openscout/ui/lib/utils';

export type MessageRole = 'user' | 'assistant';

const streamdownPlugins = { cjk, code, math, mermaid };

function MessageContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <MessageContentRoot className={cn('gap-2', className)} {...props} />;
}

function MessageResponse({ children, className, ...props }: React.ComponentProps<'div'>) {
  const markdown = typeof children === 'string' ? children : null;

  return (
    <div
      data-slot="message-response"
      className={cn(
        'min-w-0 text-sm leading-relaxed [&_.katex-display]:overflow-x-auto [&_pre]:overflow-x-auto',
        className,
      )}
      {...props}
    >
      {markdown === null ? (
        children
      ) : (
        <Streamdown plugins={streamdownPlugins}>{markdown}</Streamdown>
      )}
    </div>
  );
}

function MessageActions({ className, ...props }: React.ComponentProps<'div'>) {
  return <MessageFooter className={cn('px-0', className)} {...props} />;
}

type MessageProps = Omit<React.ComponentProps<'div'>, 'children'> & {
  role?: MessageRole;
  children?: React.ReactNode;
  contentClassName?: string;
  actions?: React.ReactNode;
};

function Message({
  role = 'assistant',
  className,
  contentClassName,
  actions,
  children,
  ...props
}: MessageProps) {
  if (role === 'user') {
    return (
      <MessageRoot align="end" className={className} {...props}>
        <MessageContent className={contentClassName}>
          <Bubble align="end" variant="muted">
            <BubbleContent>{children}</BubbleContent>
          </Bubble>
          {actions ? <MessageActions>{actions}</MessageActions> : null}
        </MessageContent>
      </MessageRoot>
    );
  }

  return (
    <MessageRoot className={className} {...props}>
      <MessageContent className={contentClassName}>
        <MessageResponse>{children}</MessageResponse>
        {actions ? <MessageActions>{actions}</MessageActions> : null}
      </MessageContent>
    </MessageRoot>
  );
}

type MessageActionProps = React.ComponentProps<typeof Button> & {
  label: string;
};

function MessageAction({ label, className, ...props }: MessageActionProps) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      className={cn(className)}
      {...props}
    />
  );
}

function MessageCopyButton({
  value,
  label = 'Copy',
  className,
  onClick,
}: {
  value: string;
  label?: string;
  className?: string;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
}) {
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timeout);
  }, [copied]);

  return (
    <MessageAction
      label={copied ? 'Copied' : label}
      aria-live="polite"
      className={cn(className)}
      onClick={(event) => {
        onClick?.(event);
        navigator.clipboard
          ?.writeText(value)
          .then(() => setCopied(true))
          .catch(() => {});
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </MessageAction>
  );
}

export {
  Message,
  MessageAction,
  MessageActions,
  MessageContent,
  MessageCopyButton,
  MessageResponse,
};
