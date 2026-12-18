import React, { useEffect, useState } from 'react';
import { Image, Pressable, StyleSheet, TextInput, View, type TextInputProps } from 'react-native';

export function PasswordField({ accessibilityLabel, editable, style, ...input }: TextInputProps & {
  accessibilityLabel: string;
}) {
  const [visible, setVisible] = useState(false);
  useEffect(() => { if (editable === false) setVisible(false); }, [editable]);
  const show = visible && editable !== false;
  return <View style={styles.control}>
    <TextInput {...input} accessibilityLabel={accessibilityLabel} editable={editable}
      style={[style, styles.input]} secureTextEntry={!show} autoCapitalize="none"
      autoCorrect={false} spellCheck={false}/>
    <Pressable accessibilityRole="button"
      accessibilityLabel={`${show ? 'Hide' : 'Show'} ${accessibilityLabel.toLowerCase()}`}
      accessibilityState={{ disabled: editable === false }} disabled={editable === false}
      style={({ pressed }) => [styles.toggle, pressed && styles.pressed]}
      onPress={() => setVisible(value => !value)}>
      <Image accessible={false} style={styles.icon}
        source={show ? require('../assets/eye-off.png') : require('../assets/eye.png')}/>
    </Pressable>
  </View>;
}
const styles = StyleSheet.create({
  control: { position: 'relative', justifyContent: 'center' },
  input: { paddingRight: 56 },
  toggle: { position: 'absolute', right: 2, width: 44, height: 44, borderRadius: 8,
    justifyContent: 'center', alignItems: 'center' },
  pressed: { backgroundColor: '#EAF0FA' },
  icon: { width: 22, height: 22 },
});
