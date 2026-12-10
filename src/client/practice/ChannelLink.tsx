import { routeSearch } from '../../shared/deployment';

export function shelfUrl(channel = '', search = '') {
  const params = new URLSearchParams(routeSearch());
  for (const key of Array.from(params.keys())) {
    if (!['sim', 'dur', 'fail'].includes(key)) params.delete(key);
  }
  if (channel) params.set('channel', channel);
  if (search) params.set('search', search);
  return '#/' + (params.size ? '?' + params : '');
}

export function ChannelLink({ channel }: { channel: string }) {
  return <a className="pr-channel-link" href={shelfUrl(channel)}
    title={`Show saved videos from ${channel}`}>{channel}</a>;
}
