(function () {
  'use strict';

  function onReady(fn) {
    if (document.readyState !== 'loading') fn();
    else document.addEventListener('DOMContentLoaded', fn);
  }

  function closeMenus(except) {
    document.querySelectorAll('.menu-panel.open').forEach(function (panel) {
      if (panel !== except) {
        panel.classList.remove('open');
        var owner = panel.closest('.menu');
        var trigger = owner && owner.querySelector('[aria-expanded="true"]');
        if (trigger) trigger.setAttribute('aria-expanded', 'false');
      }
    });
  }

  onReady(function () {
    var app = document.querySelector('.app');
    var sidebar = document.getElementById('sidebar');
    var overlay = document.querySelector('.drawer-overlay');

    function setDrawer(open) {
      if (!sidebar) return;
      sidebar.classList.toggle('open', open);
      if (overlay) overlay.classList.toggle('open', open);
    }

    document.querySelectorAll('[data-toggle-sidebar]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (window.innerWidth < 640 && sidebar && !app.classList.contains('exam-shell')) {
          setDrawer(!sidebar.classList.contains('open'));
          return;
        }
        if (!app) return;
        app.classList.toggle('collapsed');
        try { localStorage.setItem('sidebarCollapsed', app.classList.contains('collapsed') ? '1' : '0'); } catch (e) {}
      });
    });

    if (overlay) overlay.addEventListener('click', function () { setDrawer(false); });

    if (app && window.innerWidth >= 640) {
      try { if (localStorage.getItem('sidebarCollapsed') === '1') app.classList.add('collapsed'); } catch (e) {}
    }

    document.querySelectorAll('[data-toggle-menu]').forEach(function (trigger) {
      trigger.addEventListener('click', function (event) {
        event.stopPropagation();
        var owner = trigger.closest('.menu');
        var panel = owner && owner.querySelector('.menu-panel');
        if (!panel) return;
        var open = !panel.classList.contains('open');
        closeMenus(panel);
        panel.classList.toggle('open', open);
        trigger.setAttribute('aria-expanded', String(open));
      });
    });

    document.addEventListener('click', function (event) {
      if (!event.target.closest('.menu')) closeMenus(null);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { closeMenus(null); setDrawer(false); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        var search = document.querySelector('[data-command-search]');
        if (search) { event.preventDefault(); search.focus(); }
      }
    });

    document.querySelectorAll('[data-toggle-submenu]').forEach(function (trigger) {
      trigger.addEventListener('click', function () {
        var list = trigger.nextElementSibling;
        var open = trigger.getAttribute('aria-expanded') === 'true';
        trigger.setAttribute('aria-expanded', String(!open));
        if (list) list.hidden = open;
      });
    });

    document.querySelectorAll('.seg, [data-tabs]').forEach(function (group) {
      group.addEventListener('click', function (event) {
        var btn = event.target.closest('button, a');
        if (!btn || !group.contains(btn)) return;
        group.querySelectorAll('.active').forEach(function (a) { a.classList.remove('active'); });
        btn.classList.add('active');
      });
    });
  });
})();
