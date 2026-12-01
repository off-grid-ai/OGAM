// The keyboard library in the translation preview. A browser has no software keyboard to move for, so
// its views are React Native Web's own: the app's vertical ScrollView (components/ScrollView.tsx) keeps
// its scrolling and styles, and a KeyboardAvoidingView keeps its layout. Everything else is the stub.
const React = require('react');
const { ScrollView, View } = require('react-native');
const stub = require('./native-stub.js');

// The keyboard-only props are taken off before they reach the web view.
const KeyboardAwareScrollView = React.forwardRef(
  function KeyboardAwareScrollView(
    {
      bottomOffset: _bottomOffset,
      disableScrollOnKeyboardHide: _disableScrollOnKeyboardHide,
      enabled: _enabled,
      extraKeyboardSpace: _extraKeyboardSpace,
      ...props
    },
    ref,
  ) {
    return React.createElement(ScrollView, { ref, ...props });
  },
);

function KeyboardAvoidingView({
  behavior: _behavior,
  keyboardVerticalOffset: _keyboardVerticalOffset,
  contentContainerStyle: _contentContainerStyle,
  enabled: _enabled,
  ...props
}) {
  return React.createElement(View, props);
}

const web = { KeyboardAwareScrollView, KeyboardAvoidingView };

module.exports = new Proxy(web, {
  get(target, property) {
    return property in target ? target[property] : stub[property];
  },
});
