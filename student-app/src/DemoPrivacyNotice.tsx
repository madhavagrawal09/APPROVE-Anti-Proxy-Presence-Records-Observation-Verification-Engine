import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

export function DemoPrivacyNotice() {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.section}>
      <Pressable accessibilityRole="button" accessibilityLabel="Demo privacy notice" aria-expanded={open} accessibilityState={{ expanded: open }}
        onPress={() => setOpen(value => !value)} style={styles.toggle}>
        <Text style={styles.link}>Demo privacy notice</Text>
        <Text style={styles.link} accessible={false}>{open ? '−' : '+'}</Text>
      </Pressable>
      {open && <View style={styles.card}>
        <Text accessibilityRole="header" style={styles.title}>Privacy during the APPROVE demo</Text>
        <Text style={styles.copy}>This is a prototype for demonstration. Use sample accounts only. Do not enter real student records here.</Text>
        <Text accessibilityRole="header" style={styles.heading}>What we collect and why</Text>
        <Text style={styles.copy}>APPROVE uses your demo name, enrollment number and class roster to identify the right class record. It records check-in times, which checks passed, and attendance results or corrections.</Text>
        <Text style={styles.copy}>To verify a check-in, the app reads the classroom QR on your device. The mobile app can also send a code received from the room’s Bluetooth beacon and proof from your approved device key. Camera images are not uploaded. The private key stays on your device; APPROVE stores the public key for verification.</Text>
        <Text accessibilityRole="header" style={styles.heading}>Who can see it</Text>
        <Text style={styles.copy}>Students can see their own attendance. Assigned faculty can view and review records for the classes they teach. Authorized admins can manage demo accounts, rosters, device approvals and reports. Authorized project operators may access demo records for support and maintenance.</Text>
        <Text accessibilityRole="header" style={styles.heading}>How long it is kept</Text>
        <Text style={styles.copy}>The demo database has no automatic deletion schedule. Demo records stay there until the project team clears or resets the demo. This is not a retention policy for real student records.</Text>
        <Text style={styles.copy}>Ask the demo organizer if you have a privacy question or need a demo record corrected or removed.</Text>
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {marginTop: 12},
  toggle: {minHeight: 48, paddingHorizontal: 4, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  link: {color: '#20458F', fontSize: 15, fontWeight: '600', textDecorationLine: 'underline'},
  card: {padding: 17, gap: 9, backgroundColor: '#FFF', borderRadius: 12, borderWidth: 1, borderColor: '#D6DFEB'},
  title: {color: '#16243B', fontSize: 19, fontWeight: '700'},
  heading: {color: '#16243B', fontSize: 15, fontWeight: '700', marginTop: 3},
  copy: {color: '#324B68', fontSize: 15, lineHeight: 22},
});
