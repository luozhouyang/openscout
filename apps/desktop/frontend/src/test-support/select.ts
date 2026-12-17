import { screen } from '@testing-library/react';

/** The subset of a user-event instance (or its static object) tests need. */
type Clicker = { click: (element: Element) => Promise<unknown> };

/**
 * Chooses an option from a shadcn/Base UI Select. Native `selectOptions` only
 * works on a <select>, so tests open the trigger and click the option list.
 */
export async function chooseOption(
  user: Clicker,
  trigger: HTMLElement,
  optionName: string,
): Promise<void> {
  await user.click(trigger);
  await user.click(await screen.findByRole('option', { name: optionName }));
}
