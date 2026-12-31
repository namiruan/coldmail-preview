import { NavLink } from 'react-router';
import { LayoutTemplate, BarChart3 } from 'lucide-react';

/**
 * 머리말의 화면 전환. 템플릿(미리보기)과 성과 두 화면을 오간다.
 * 모양은 Segment 를 빌리되 실제로는 링크다 — 주소가 바뀌고, 새 탭으로도 열린다.
 */
export function AppNav() {
  const items = [
    { to: '/', end: true, icon: <LayoutTemplate className="ico-sm" />, label: '템플릿' },
    { to: '/performance', end: false, icon: <BarChart3 className="ico-sm" />, label: '성과' },
  ];
  return (
    <nav className="segment app__nav" aria-label="화면 전환">
      {items.map(it => (
        <NavLink
          key={it.to}
          to={it.to}
          end={it.end}
          className={({ isActive }) =>
            `segment__item app__nav-item${isActive ? ' segment__item--selected app__nav-item--on' : ''}`}
        >
          {it.icon}
          <span>{it.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
