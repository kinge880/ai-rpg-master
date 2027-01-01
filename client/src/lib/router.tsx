import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';

interface Router {
  path: string;
  query: URLSearchParams;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

const RouterContext = createContext<Router | null>(null);

export const RouterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [href, setHref] = useState(() => window.location.pathname + window.location.search);

  useEffect(() => {
    const sync = () => setHref(window.location.pathname + window.location.search);
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    const samePage = to.split('?')[0] === window.location.pathname;
    window.history[options?.replace ? 'replaceState' : 'pushState']({}, '', to);
    setHref(to);
    if (!samePage) window.scrollTo(0, 0);
  }, []);

  const value = useMemo(() => {
    const [path, search = ''] = href.split('?');
    return { path, query: new URLSearchParams(search), navigate };
  }, [href, navigate]);

  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
};

export const useRouter = (): Router => {
  const router = useContext(RouterContext);
  if (!router) throw new Error('useRouter precisa do RouterProvider');
  return router;
};

export const Link: React.FC<React.AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }> = ({ to, onClick, ...props }) => {
  const { navigate } = useRouter();
  return (
    <a
      {...props}
      href={to}
      onClick={(e) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
        e.preventDefault();
        navigate(to);
      }}
    />
  );
};
