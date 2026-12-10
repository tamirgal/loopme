import { Fragment } from 'react';
import { creditsOf } from '../../shared/practiceLibrary';
import { routeSearch } from '../../shared/deployment';

export function shelfUrl(credit = '', search = '') {
  const params = new URLSearchParams(routeSearch());
  for (const key of Array.from(params.keys())) {
    if (!['sim', 'dur', 'fail'].includes(key)) params.delete(key);
  }
  if (credit) params.set('credit', credit);
  if (search) params.set('search', search);
  return '#/' + (params.size ? '?' + params : '');
}

export function CreditLink({ name }: { name: string }) {
  return <a className="pr-channel-link" href={shelfUrl(name)}
    title={`Show saved videos featuring or uploaded by ${name}`}>{name}</a>;
}

export function VideoCredits({ artist = '', channel }: { artist?: string; channel: string }) {
  return <>{creditsOf({ artist, channel }).map((credit, i) => (
    <Fragment key={credit.label}>{i > 0 && ' · '}<CreditLink name={credit.value} /></Fragment>
  ))}</>;
}
