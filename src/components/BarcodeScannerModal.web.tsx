import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TouchableOpacity, Modal, StyleSheet, TextInput } from 'react-native';
import { BrowserMultiFormatReader, BarcodeFormat, DecodeHintType, NotFoundException } from '@zxing/library';
import { Colors } from '../theme/colors';
import { Radius, Spacing } from '../theme/tokens';
import Icon from './ui/Icon';

interface Props {
    visible: boolean;
    onClose: () => void;
    // Fires once per scan -- the caller owns closing the modal (or not,
    // e.g. to show an inline "no item found" state on top of it).
    onScanned: (code: string) => void;
    title?: string;
    hint?: string;
}

// Same format list as the native version (BarcodeScannerModal.tsx) -- the
// formats a real SME's stock is actually printed with, not every format
// zxing can decode.
const HINTS = new Map<DecodeHintType, any>([
    [DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.QR_CODE,
    ]],
]);

type CameraState = 'starting' | 'live' | 'denied' | 'unsupported';

// Metro picks this file over BarcodeScannerModal.tsx for web builds (the
// .web.tsx platform-extension convention) -- the native file's own
// CAMERA_SCANNING_SUPPORTED flag used to route every web user (phone
// browsers included, since there's no published app yet -- Platform.OS is
// 'web' regardless of the device) straight to manual entry, because
// expo-camera's web camera only ever decodes QR, not real product
// barcodes. This file replaces that dead end with a real decoder
// (@zxing/library) driven directly off getUserMedia, which reads EAN/UPC/
// Code128 from a live video feed in any modern browser -- phone or laptop.
export default function BarcodeScannerModal({ visible, onClose, onScanned, title = 'Scan Barcode', hint }: Props) {
    const [manualOnly, setManualOnly] = useState(false);
    const [manualCode, setManualCode] = useState('');
    const [cameraState, setCameraState] = useState<CameraState>('starting');
    const containerRef = useRef<any>(null);
    const readerRef = useRef<BrowserMultiFormatReader | null>(null);
    const videoElRef = useRef<HTMLVideoElement | null>(null);
    const lockedRef = useRef(false);

    useEffect(() => {
        if (visible) {
            setManualOnly(false);
            setManualCode('');
            setCameraState('starting');
            lockedRef.current = false;
        }
    }, [visible]);

    useEffect(() => {
        if (!visible || manualOnly) return;
        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
            setCameraState('unsupported');
            return;
        }
        let cancelled = false;
        const video = document.createElement('video');
        video.setAttribute('playsinline', 'true');
        video.muted = true;
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.objectFit = 'cover';
        videoElRef.current = video;
        containerRef.current?.appendChild(video);

        const reader = new BrowserMultiFormatReader(HINTS);
        readerRef.current = reader;
        // facingMode 'environment' (not exact) -- phones get the rear
        // camera, laptops with only one (front-facing) camera still get
        // whatever they have instead of failing to match a constraint.
        reader.decodeFromConstraints(
            { video: { facingMode: 'environment' } },
            video,
            (result, err) => {
                if (cancelled) return;
                if (result) {
                    if (lockedRef.current) return;
                    lockedRef.current = true;
                    onScanned(result.getText());
                    return;
                }
                // Fires continuously while no barcode is in frame -- that's
                // the normal "still looking" state, not an error to surface.
                if (err && !(err instanceof NotFoundException)) {
                    console.error('[Quad360] Barcode decode error:', err);
                }
            },
        ).then(() => {
            if (!cancelled) setCameraState('live');
        }).catch((e) => {
            console.error('[Quad360] Could not start camera for barcode scanning:', e);
            if (!cancelled) setCameraState('denied');
        });

        return () => {
            cancelled = true;
            reader.reset();
            readerRef.current = null;
            if (videoElRef.current?.parentNode) videoElRef.current.parentNode.removeChild(videoElRef.current);
            videoElRef.current = null;
        };
    }, [visible, manualOnly]);

    const submitManual = () => {
        const code = manualCode.trim();
        if (!code) return;
        onScanned(code);
        setManualCode('');
    };

    return (
        <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
            <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose} />
            <View style={styles.sheet}>
                <View style={styles.handle} />
                <View style={styles.headerRow}>
                    <Text style={styles.title}>{title}</Text>
                    <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                        <Icon name="x" size={20} color={Colors.textMuted} />
                    </TouchableOpacity>
                </View>
                {!!hint && <Text style={styles.hint}>{hint}</Text>}

                {!manualOnly && cameraState !== 'unsupported' && (
                    <>
                        <View ref={containerRef} style={styles.cameraBox}>
                            {cameraState === 'starting' && (
                                <View style={styles.centerBoxOverlay}>
                                    <Text style={styles.centerText}>Requesting camera access…</Text>
                                </View>
                            )}
                            {cameraState === 'denied' && (
                                <View style={styles.centerBoxOverlay}>
                                    <Icon name="camera-off" size={28} color={Colors.textMuted} />
                                    <Text style={styles.centerText}>
                                        Camera access was denied. Allow it in your browser's site settings, or enter the code by hand below.
                                    </Text>
                                </View>
                            )}
                            {cameraState === 'live' && (
                                <>
                                    <View pointerEvents="none" style={styles.scanFrame} />
                                    <Text style={styles.scanCaption}>Point the camera at a barcode</Text>
                                </>
                            )}
                        </View>
                        <TouchableOpacity onPress={() => setManualOnly(true)} style={styles.manualToggle}>
                            <Text style={styles.manualToggleText}>Can't scan it? Enter the code manually →</Text>
                        </TouchableOpacity>
                    </>
                )}

                {(manualOnly || cameraState === 'unsupported') && (
                    <View style={styles.manualBox}>
                        {cameraState === 'unsupported' && (
                            <Text style={styles.hint}>
                                This browser can't access a camera here — type the code printed under the barcode instead.
                            </Text>
                        )}
                        <TextInput
                            style={styles.input}
                            value={manualCode}
                            onChangeText={setManualCode}
                            placeholder="e.g. 6154000123457"
                            placeholderTextColor={Colors.textMuted}
                            autoFocus={manualOnly}
                            onSubmitEditing={submitManual}
                        />
                        <TouchableOpacity style={[styles.primaryBtn, !manualCode.trim() && styles.primaryBtnDisabled]} onPress={submitManual} disabled={!manualCode.trim()}>
                            <Text style={styles.primaryBtnText}>Use This Code</Text>
                        </TouchableOpacity>
                        {cameraState !== 'unsupported' && (
                            <TouchableOpacity onPress={() => setManualOnly(false)} style={styles.manualToggle}>
                                <Text style={styles.manualToggleText}>← Back to camera</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                )}
            </View>
        </Modal>
    );
}

const styles = StyleSheet.create({
    overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' },
    sheet: {
        backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl,
        padding: Spacing.lg, paddingBottom: Spacing.xl,
    },
    handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: Colors.border, alignSelf: 'center', marginBottom: Spacing.md },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
    title: { fontSize: 17, fontWeight: '800', color: Colors.textPrimary },
    hint: { fontSize: 12.5, color: Colors.textMuted, marginBottom: Spacing.md, lineHeight: 18 },

    cameraBox: { height: 260, borderRadius: Radius.lg, overflow: 'hidden', backgroundColor: '#000', marginBottom: Spacing.sm },
    scanFrame: {
        position: 'absolute', top: '25%', left: '15%', right: '15%', bottom: '25%',
        borderWidth: 2, borderColor: '#ffffffcc', borderRadius: Radius.md,
    },
    scanCaption: {
        position: 'absolute', bottom: 12, left: 0, right: 0, textAlign: 'center',
        color: '#fff', fontSize: 12, fontWeight: '600',
    },
    centerBoxOverlay: {
        position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
        alignItems: 'center', justifyContent: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.lg,
    },
    centerText: { fontSize: 13, color: '#fff', textAlign: 'center' },

    manualToggle: { alignSelf: 'center', paddingVertical: Spacing.sm },
    manualToggleText: { fontSize: 12.5, color: Colors.primary, fontWeight: '700' },

    manualBox: { gap: Spacing.sm },
    input: {
        backgroundColor: Colors.bg, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.sm,
        paddingHorizontal: Spacing.md, paddingVertical: 12, color: Colors.textPrimary, fontSize: 15,
    },

    primaryBtn: { backgroundColor: Colors.primary, paddingVertical: 13, borderRadius: Radius.md, alignItems: 'center', marginTop: 4 },
    primaryBtnDisabled: { opacity: 0.5 },
    primaryBtnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
});
