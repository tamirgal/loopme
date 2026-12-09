import { createContext, useContext } from 'react';

export const privateHost = 'https://www.youtube-nocookie.com';
export const accountHost = 'https://www.youtube.com';
export const YouTubeHost = createContext<string>(accountHost);
export const useYouTubeHost = () => useContext(YouTubeHost);
