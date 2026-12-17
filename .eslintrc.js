const TOUCHABLE_IMPORTS = {
  name: 'react-native',
  importNames: ['TouchableOpacity', 'Pressable', 'Switch'],
  message: 'Import TouchableOpacity, Pressable and Switch from src/components/Touchable (@offgrid/core/components/Touchable in pro): they count the tap.',
};
const BARE_SEARCH_FIELD = {
  group: ['**/SearchField'],
  message: 'A search above a list is ListSearchBar (src/components/ListSearchBar): it carries the header surface and edge, so rows never scroll under a bare field.',
};

const NATIVE_SCROLL = {
  name: 'react-native',
  importNames: ['ScrollView'],
  message: 'Import ScrollView from src/components/ScrollView: it keeps the focused text field above the keyboard.',
};

const SWIPE_ROW = {
  name: 'react-native-gesture-handler/Swipeable',
  message: 'A row you swipe to delete is SwipeToDelete (src/components/SwipeToDelete): one trash button, aligned to the row and inset from the edge.',
};

// Every list spreads LIST_CLIPPING_PROPS: Android clipping crashes Fabric. Tests too.
const LIST_CLIPPING_RULE = {
  selector:
    "JSXOpeningElement:matches([name.name=/^(FlatList|SectionList|VirtualizedList)$/], [name.property.name=/^(FlatList|SectionList|VirtualizedList)$/]):not(:has(JSXSpreadAttribute[argument.name='LIST_CLIPPING_PROPS']))",
  message:
    'Spread {...LIST_CLIPPING_PROPS} (src/constants/listClipping.ts) on every list: Android clipping crashes Fabric.',
};

// Product styles only: a test types exact sizes to check what a component returns.
const DESIGN_TOKEN_RULES = [
  // The design system owns every gap and corner (@offgrid/design). A number typed into a style
  // is a value the system never saw, so it drifts between screens and platforms. 0 and 1 (none,
  // hairline) and negative offsets are not steps, so they stay.
  {
    selector:
      "Property[key.name=/^(margin|padding)(Top|Bottom|Left|Right|Horizontal|Vertical|Start|End)?$|^(gap|rowGap|columnGap)$/][value.type='Literal'][value.value>1]",
    message: 'Use a SPACING token (src/constants, from @offgrid/design) instead of a typed number.',
  },
  {
    selector:
      "Property[key.name=/^border(Top|Bottom)?(Left|Right|Start|End)?Radius$/][value.type='Literal'][value.value>1]",
    message: 'Use a RADIUS token (src/constants, from @offgrid/design) instead of a typed number.',
  },
  // Type is a token too: size, line height and tracking come from TYPOGRAPHY / TRACKING, which
  // derive the line height from the size and the spacing grid.
  {
    selector: "Property[key.name=/^(fontSize|lineHeight)$/][value.type='Literal']",
    message: 'Spread a TYPOGRAPHY token (src/constants, from @offgrid/design): size and line height are derived, not typed.',
  },
  {
    selector: "Property[key.name='letterSpacing'][value.type='Literal'][value.value!=0]",
    message: 'Use a TRACKING step (src/constants, from @offgrid/design) instead of a typed letter-spacing.',
  },
];

module.exports = {
  root: true,
  extends: [
    '@react-native',
    // SonarJS: Sonar-grade bug/smell detection in normal lint — free, local, and it covers
    // PRO too (pro has no cloud Sonar project; a private cloud project is paid-by-LOC). Most
    // rules stay at `error` (recommended default) as a forward guard; the handful already
    // tripped on legacy code are `warn` below with a logged burn-down (GAPS_BACKLOG).
    'plugin:sonarjs/recommended-legacy',
  ],
  plugins: [
    'react-native',
    'react',
    'react-hooks',
    'sonarjs',
  ],
  env: {
    jest: true,
    browser: true,
    node: true,
    es6: true,
  },
  rules: {
    // TypeScript
    '@typescript-eslint/no-unused-vars': [
      'error',
      {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      },
    ],
    'no-shadow': 'off',
    '@typescript-eslint/no-shadow': 'error',

    // Code quality (built-in)
    'no-empty': 'error',
    'no-else-return': 'error',
    'prefer-template': 'error',
    // Dead-branch killers (the "AI leftover" class) — untyped, cheap, high signal, zero current hits.
    'no-unreachable': 'error',
    'no-constant-condition': ['error', { checkLoops: false }],
    'no-constant-binary-expression': 'error',
    'max-params': ['warn', 5],
    complexity: ['warn', 25],
    'max-lines-per-function': ['warn', 350],
    'max-lines': ['warn', 1000],
    // React hooks
    'react-hooks/rules-of-hooks': 'error',
    'react-hooks/exhaustive-deps': 'warn',

    // React Native
    'react-native/no-unused-styles': 'error',
    'react-native/no-inline-styles': 'error',
    'react-native/no-color-literals': 'error',
    'react-native/no-raw-text': 'error',
    'react-native/no-single-element-style-arrays': 'error',

    // SonarJS — every rule stays at the recommended `error` (a real forward guard on new code)
    // EXCEPT the two handled here:
    //  - no-duplicate-string OFF: it fights RN styling — 'space-between'/'center'/'row' and color
    //    literals repeat by design across StyleSheet objects; a constant per style value is noise,
    //    not clarity. The one low-value SonarJS rule for this codebase.
    //  - the rest are `warn` (already tripped on legacy core; burn-down in docs/GAPS_BACKLOG.md,
    //    ratchet each back to `error` as its count hits zero).
    'sonarjs/no-duplicate-string': 'off',
    'sonarjs/prefer-single-boolean-return': 'warn',
    'sonarjs/no-nested-template-literals': 'warn',
    'sonarjs/no-collapsible-if': 'warn',
    'sonarjs/prefer-immediate-return': 'warn',
    'sonarjs/no-duplicated-branches': 'warn',

    // Android Fabric crash guard: FlatList turns removeClippedSubviews ON by default on
    // Android, which crashes the draw pass (NPE on View.mViewFlags in dispatchDraw). Every
    // list must spread the one shared default, src/constants/listClipping.ts.
    'no-restricted-syntax': [
      'error',
      LIST_CLIPPING_RULE,
      ...DESIGN_TOKEN_RULES,
    ],
    // Every tap is counted by testID (docs/ANALYTICS.md, session_summary.actions) through the app's own
    // touchables. Importing react-native's directly would leave that button uncounted.
    // A search that stays put above a list is the shared ListSearchBar: a bare SearchField has no
    // surface or edge, so rows scroll up to it and are cut with no separation (DESIGN_PHILOSOPHY,
    // Mobile components). Only a field that scrolls with its content may use SearchField itself.
    'no-restricted-imports': ['error', { paths: [TOUCHABLE_IMPORTS, NATIVE_SCROLL, SWIPE_ROW], patterns: [BARE_SEARCH_FIELD] }],
  },
  overrides: [
    {
      files: ['src/components/Touchable.tsx'],
      rules: { 'no-restricted-imports': 'off' },
    },
    {
      files: ['src/components/SwipeToDelete.tsx'],
      rules: { 'no-restricted-imports': ['error', { paths: [TOUCHABLE_IMPORTS, NATIVE_SCROLL], patterns: [BARE_SEARCH_FIELD] }] },
    },
    {
      // The one place React Native's ScrollView is wrapped.
      files: ['src/components/ScrollView.tsx'],
      rules: { 'no-restricted-imports': ['error', { paths: [TOUCHABLE_IMPORTS, SWIPE_ROW], patterns: [BARE_SEARCH_FIELD] }] },
    },
    {
      // The bar itself, and fields that sit inside their own scroll view (they scroll away with it).
      files: [
        'src/components/ListSearchBar.tsx',
        'src/screens/ModelsScreen/EmbeddingModelsTab.tsx',
        'src/screens/ModelsScreen/TranscriptionModelsTab.tsx',
        '**/audio/ui/VoiceModelSearch.tsx', // pro/: globs here resolve from pro's own config
      ],
      rules: { 'no-restricted-imports': ['error', { paths: [TOUCHABLE_IMPORTS, NATIVE_SCROLL, SWIPE_ROW] }] },
    },
    {
      files: ['scripts/physical-sync/**/*.mjs'],
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
      },
    },
    {
      // Relax structural rules in test files — large test suites and helpers are acceptable
      files: [
        '__tests__/**/*',
        'scripts/physical-sync/__tests__/**/*.mjs',
        '*.test.ts',
        '*.test.tsx',
        'jest.setup.ts',
      ],
      rules: {
        'max-lines': 'off',
        'max-lines-per-function': 'off',
        'max-params': 'off',
        complexity: 'off',
        'react-native/no-inline-styles': 'off',
        'react-native/no-raw-text': 'off',
        'react-native/no-color-literals': 'off',
        // Duplicate test bodies (identical arrange/act across cases) are acceptable and clearer
        // than over-DRYing tests; the real-bug SonarJS rules (mischeck, unused-collection, etc.)
        // stay ON for tests — they caught a tautology assertion + a dead collection here.
        'sonarjs/no-identical-functions': 'off',
        'sonarjs/cognitive-complexity': 'off',
        'no-restricted-imports': 'off',
        'no-restricted-syntax': ['error', LIST_CLIPPING_RULE],
      },
    },
  ],
};
