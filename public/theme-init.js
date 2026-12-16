(function () {
  try {
    var savedTheme = localStorage.getItem('theme');
    var resolvedDark = savedTheme ? savedTheme === 'dark' : true;
    if (resolvedDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    var csMeta = document.querySelector('meta[name="color-scheme"]');
    if (csMeta) {
      csMeta.setAttribute(
        'content',
        savedTheme === 'dark' || savedTheme === 'light' ? savedTheme : 'dark light'
      );
    }
  } catch (e) {
    // Storage access may be restricted cleanly
  }
})();
