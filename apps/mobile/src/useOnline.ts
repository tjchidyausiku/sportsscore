import { useNetworkState } from 'expo-network';

/**
 * Whether the phone thinks it has a connection; true until it knows. Only a hint for what to
 * show: it can be wrong both ways, so never a reason not to try.
 */
export function useOnline(): boolean {
  const { isConnected, isInternetReachable } = useNetworkState();
  return isConnected !== false && isInternetReachable !== false;
}
