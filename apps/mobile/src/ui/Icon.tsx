import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';

export type IconName = ComponentProps<typeof Ionicons>['name'];

/** Always next to words, so a screen reader passes over it. */
export function Icon(props: { name: IconName; color: string; size?: number }) {
  return (
    <Ionicons
      name={props.name}
      size={props.size ?? 24}
      color={props.color}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    />
  );
}
