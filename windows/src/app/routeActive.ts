// Pages under the one on top stay mounted (so going back keeps their scroll and state), but only the top page is
// active: hidden pages don't follow the engine or answer keys.

import { createContext, useContext } from 'react';

const RouteActive = createContext(true);

export const RouteActiveProvider = RouteActive.Provider;

/** True while this page is the one on top. */
export const useRouteActive = () => useContext(RouteActive);
