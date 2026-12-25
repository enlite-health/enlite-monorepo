import { useState, useRef } from 'react';

interface DistanceSliderProps {
  value: number;
  onChange: (value: number) => void;
  options?: number[];
}

export const DistanceSlider = ({
  value,
  onChange,
  options = [5, 10, 20, 50],
}: DistanceSliderProps) => {
  const [isDragging, setIsDragging] = useState(false);
  const trackRef = useRef<HTMLDivElement>(null);

  // Position by option index (evenly spaced stops), not by km: 5 and 10 km on a 1..50 scale were 35 px apart.
  const nearestIndex = (val: number): number =>
    options.reduce((best, curr, i) => (Math.abs(curr - val) < Math.abs(options[best] - val) ? i : best), 0);
  const getSliderPosition = (val: number): number =>
    options.length < 2 ? 0 : (nearestIndex(val) / (options.length - 1)) * 100;

  const calculateValueFromPosition = (clientX: number) => {
    if (!trackRef.current) return;
    const rect = trackRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(clientX - rect.left, rect.width));
    const percentage = x / rect.width;

    // Snap to the nearest stop
    onChange(options[Math.round(percentage * (options.length - 1))]);
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    setIsDragging(true);
    calculateValueFromPosition(e.clientX);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (isDragging) {
      calculateValueFromPosition(e.clientX);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    setIsDragging(false);
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  };

  return (
    <div className="flex flex-col gap-6 w-full max-w-[1200px]">
      <div className="flex flex-col gap-2">
        {/* Slider Track Container */}
        <div 
          className="relative w-full h-[24px] cursor-pointer touch-none"
          ref={trackRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          {/* Background Track */}
          <div className="absolute top-[4px] left-0 w-full h-[16px] bg-[#E5E7EB] rounded-full" />
          
          {/* Active Track */}
          <div 
            className="absolute top-[4px] left-0 h-[16px] bg-[#180149] rounded-full opacity-20 pointer-events-none" 
            style={{ width: `${getSliderPosition(value)}%` }} 
          />

          {/* Thumb */}
          <div
            className="absolute top-0 w-[24px] h-[24px] bg-[#180149] rounded-full transition-all duration-75 ease-out shadow-md pointer-events-none flex items-center justify-center"
            style={{
              left: `calc(${getSliderPosition(value)}% - ${getSliderPosition(value) === 100 ? 24 : getSliderPosition(value) === 0 ? 0 : 12}px)`,
            }}
          >
            <div className="w-[10px] h-[10px] bg-white rounded-full" />
          </div>
        </div>

        {/* KM Labels - Clickable Shortcuts */}
        <div className="relative w-full mt-2 h-[44px]">
          {options.map((km) => {
            const position = getSliderPosition(km);
            
            return (
              <button
                key={km}
                type="button"
                onClick={() => onChange(km)}
                className={`absolute min-h-[44px] min-w-[44px] px-1 font-lexend font-semibold text-[14px] sm:text-[24px] leading-[130%] transition-colors
                  ${value === km ? 'text-[#180149]' : 'text-[#6B7280] hover:text-[#374151]'}`}
                style={{
                  left: `${position}%`,
                  transform: `translateX(${position === 0 ? '0%' : position === 100 ? '-100%' : '-50%'})`,
                }}
              >
                {km}km
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
