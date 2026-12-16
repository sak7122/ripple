import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Button, Inline, Link, Lozenge, SectionMessage, Stack, Text } from '@forge/react';
import { invoke, view } from '@forge/bridge';

/** Sits on every Confluence page, and closes itself unless the page has flagged work. */
function Banner() {
  const [banner, setBanner] = useState(null);

  useEffect(() => {
    invoke('pageBanner')
      .then((found) => (found ? setBanner(found) : view.close()))
      .catch(() => view.close());
  }, []);

  if (!banner) return null;
  return (
    <SectionMessage appearance="warning" title={banner.title}>
      <Stack space="space.100" alignInline="start">
        {banner.tickets.slice(0, 5).map((ticket) => (
          <Inline key={ticket.key} space="space.100" alignBlock="center" shouldWrap>
            <Link href={`/browse/${ticket.key}`} openNewTab>{ticket.key}</Link>
            <Text>{ticket.summary}</Text>
            <Lozenge appearance="new" isBold>{ticket.action}</Lozenge>
          </Inline>
        ))}
        {banner.tickets.length > 5 && <Text>And {banner.tickets.length - 5} more. Open Ripple from Apps to see them all.</Text>}
        <Button appearance="subtle" spacing="compact" onClick={() => view.close()}>Hide</Button>
      </Stack>
    </SectionMessage>
  );
}

ForgeReconciler.render(<Banner />);
